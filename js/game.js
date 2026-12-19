(function () {
    'use strict';

    const canvas = document.getElementById('gameCanvas');
    const renderer = new Renderer.Renderer(canvas);
    // Явно, а не лениво из HUD.update(): saveRun/showResults раньше
    // могли получить _tableBody === null при событии раньше первого кадра
    HUD.init();

    window.addEventListener('resize', function () {
        renderer.resize();
    });

    // ===== Web Worker =====
    // Вся физика и эволюция выполняются в js/physics_worker.js.
    // Main thread только рендерит последние снапшоты состояния и обновляет HUD.
    let _worker = null;
    let _paused = false;
    let _population = [];
    let _prevIndexed = [];
    let _carIndex = 0;
    let _generation = 0;
    let _avgScores = [0];
    let _maxScores = [0];
    let _currentChromo = null;
    let _lastSnapshot = null;
    let _cameraSnapPending = false;
    let _lastCarIndex = -1;
    let _runsThisGen = false;

    // Ссылки на DOM диалога вставки объявлены до обработчика keydown,
    // который читает pasteDialog (иначе возникла бы зависимость от TDZ).
    const pasteBtn = document.getElementById('pasteBtn');
    const pasteDialog = document.getElementById('pasteDialog');
    const pasteTextarea = document.getElementById('pasteTextarea');
    const pasteError = document.getElementById('pasteError');
    const pasteOk = document.getElementById('pasteOk');
    const pasteCancel = document.getElementById('pasteCancel');

    window.addEventListener('keydown', function (e) {
        if (e.code !== 'Space') return;
        const tag = e.target && e.target.tagName;
        if (tag === 'TEXTAREA' || tag === 'INPUT' || pasteDialog.classList.contains('open')) return;
        e.preventDefault();
        _paused = !_paused;
        if (_worker) _worker.postMessage({ type: _paused ? 'pause' : 'resume' });
    });

    const SUN_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
    const MOON_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

    const themeBtn = document.getElementById('themeToggle');
    themeBtn.innerHTML = Theme.isDark() ? SUN_ICON : MOON_ICON;
    themeBtn.addEventListener('click', function () {
        Theme.toggle();
        themeBtn.innerHTML = Theme.isDark() ? SUN_ICON : MOON_ICON;
    });

    function openPasteDialog() {
        pasteTextarea.value = '';
        pasteError.style.display = 'none';
        pasteError.textContent = '';
        pasteDialog.classList.add('open');
        pasteTextarea.focus();
    }

    function closePasteDialog() {
        pasteDialog.classList.remove('open');
    }

    function doPaste() {
        const text = pasteTextarea.value.trim();
        if (!text) return;
        let chromo;
        try {
            chromo = Chromosome.deserialize(text);
        } catch (e) {
            pasteError.textContent = 'Invalid DNA: ' + e.message;
            pasteError.style.display = 'block';
            return;
        }
        chromo.parents = null;
        // _currentChromo здесь НЕ трогаем. Воркер подставит хромосому в слот
        // СЛЕДУЮЩЕЙ машины и пересоберёт мир только если вставили в слот
        // текущей (последней) машины Generation'а — лишь тогда он шлёт
        // carStarted, и _currentChromo обновится в обработчике этого
        // сообщения. Присваивание здесь отрисовало бы вставленную машину
        // поверх ещё бегущей текущей (геометрия не совпала бы с физикой).
        if (_worker) _worker.postMessage({ type: 'replaceCar', chromo: chromo });
        closePasteDialog();
    }

    pasteBtn.addEventListener('click', openPasteDialog);
    pasteOk.addEventListener('click', doPaste);
    pasteCancel.addEventListener('click', closePasteDialog);
    pasteDialog.addEventListener('click', function (e) {
        if (e.target === pasteDialog) closePasteDialog();
    });
    pasteTextarea.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            doPaste();
        }
    });
    document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && pasteDialog.classList.contains('open')) {
            closePasteDialog();
        }
    });

    HUD.setCopyCallback(function (index) {
        if (_carIndex === 0 && !_runsThisGen && _prevIndexed.length > 0) {
            return _prevIndexed[index].chromo;
        }
        return _population[index];
    });

    function onWorkerMessage(e) {
        const msg = e.data;
        switch (msg.type) {
            case 'snapshot':
                _lastSnapshot = msg.state;
                break;
            case 'population':
                _population = msg.population;
                break;
            case 'carStarted':
                _currentChromo = msg.chromo;
                _generation = msg.generation;
                _carIndex = msg.carIndex;
                _cameraSnapPending = true;
                break;
            case 'carFinished':
                _runsThisGen = true;
                HUD.saveRun(msg.carIndex, msg.score, msg.time);
                break;
            case 'generationDone':
                _avgScores = msg.avgScores;
                _maxScores = msg.maxScores;
                _prevIndexed = msg.prevIndexed;
                _population = msg.population;
                _runsThisGen = false;
                HUD.resetRuns();
                HUD.showResults(_prevIndexed);
                break;
            case 'error':
                console.error('Physics worker error:', msg.message);
                break;
        }
    }

    function frame() {
        if (_worker) _worker.postMessage({ type: 'sync' });

        const s = _lastSnapshot;
        if (s) {
            // Мгновенный снап камеры при смене машины (X мгновенно, Y — lerp в follow)
            if (_cameraSnapPending || s.carIndex !== _lastCarIndex) {
                renderer.setCamera(s.chassis.x, s.chassis.y + Config.CAMERA_Y_OFFSET);
                _lastCarIndex = s.carIndex;
                _cameraSnapPending = false;
            }

            renderer.follow(s.chassis.x, s.chassis.y);
            renderer.setFlagPos(s.flag);
            renderer.draw(s, _currentChromo);
            HUD.update(s);
            HUD.updateGeneration(s.generation, s.carIndex);
            HUD.drawGraphs(_avgScores, _maxScores);
            HUD.setPause(_paused);
        }

        requestAnimationFrame(frame);
    }

    TrackLoader.load().then(function (track) {
        Renderer.setTrackData(track);
        _worker = new Worker('js/physics_worker.js');
        _worker.onmessage = onWorkerMessage;
        _worker.onerror = function (e) {
            console.error('Physics worker failed:', e.message);
        };
        _worker.postMessage({ type: 'init', track: track });
        requestAnimationFrame(frame);
    }).catch(function (e) {
        console.error('Failed to load track:', e);
        document.body.insertAdjacentText('afterbegin', 'Error: ' + e.message);
    });

})();