const HUD = (function () {
    'use strict';

    let _container = null;
    let _scoreEl = null;
    let _timeEl = null;
    let _torqueEl = null;
    let _speedEl = null;
    let _massEl = null;
    let _tableBody = null;
    let _genEl = null;
    let _pauseEl = null;
    let _graphCanvas = null;
    let _graphCtx = null;
    let _runs = [];
    let _copyCallback = null;
    let _copyTimers = {};

    const _maxRuns = Config.POPULATION_SIZE;

    // Внешний вид HUD целиком описан в <style> index.html (см. /* ===== HUD ===== */).
    // Здесь только разметка с классами/id и логика.
    function init() {
        _container = document.createElement('div');
        _container.id = 'hudOverlay';

        _container.innerHTML =
            '<div id="hudPause">[PAUSE]</div>' +

            '<div id="hudTableContainer">' +
            '<div id="hudTableHeader">' +
            '<span class="hudColIdx">#</span>' +
            '<span class="hudColScore">Score</span>' +
            '<span class="hudColTime">Time</span></div>' +
            '<div id="hudTableBody"></div></div>' +

            '<span id="hudScore">Score: 0.0</span>' +

            '<div id="hudStats">' +
            '<div><span id="hudTime">Time: 5:00</span></div>' +
            '<div><span id="hudTorque">Torque: 0.0</span></div>' +
            '<div><span id="hudMass">Mass: 0.0</span></div>' +
            '<div><span id="hudSpeed">Speed: 0.0</span></div></div>' +

            '<div id="hudGenWrap"><span id="hudGen">Generation: 0</span></div>' +
            '<canvas id="hudGraph"></canvas>';

        document.body.appendChild(_container);

        _pauseEl = document.getElementById('hudPause');
        _scoreEl = document.getElementById('hudScore');
        _timeEl = document.getElementById('hudTime');
        _torqueEl = document.getElementById('hudTorque');
        _speedEl = document.getElementById('hudSpeed');
        _massEl = document.getElementById('hudMass');
        _tableBody = document.getElementById('hudTableBody');
        _genEl = document.getElementById('hudGen');
        _graphCanvas = document.getElementById('hudGraph');
        if (_graphCanvas) {
            _graphCtx = _graphCanvas.getContext('2d');
            _graphCanvas.width = 600;
            _graphCanvas.height = 200;
        }
    }



    function formatTime(seconds) {
        seconds = Math.max(0, Math.floor(seconds));
        const m = Math.floor(seconds / 60);
        const s = seconds % 60;
        return m + ':' + (s < 10 ? '0' : '') + s;
    }

    // st — снапшот состояния из physics worker'а
    function update(st) {
        if (!_container) init();

        _scoreEl.textContent = 'Score: ' + st.score.toFixed(1);
        _timeEl.textContent = 'Time: ' + formatTime(st.remaining);
        _torqueEl.textContent = 'Torque: ' + st.torque.toFixed(1);
        _massEl.textContent = 'Mass: ' + st.mass.toFixed(1);
        _speedEl.textContent = 'Speed: ' + st.speed.toFixed(1);
    }

    function updateGeneration(gen, carIndex) {
        if (!_genEl) return;
        _genEl.textContent = 'Generation: ' + (gen + 1) + '  Car: ' + (carIndex + 1);
    }

    // Подсветка строки и иконка «копировать» при наведении — чистый CSS
    // (.hudRow:hover, .hudRow:hover .copyIcon), обработчики не нужны.
    function _createRow(displayIndex, score, time, copyIndex, colorClass) {
        const row = document.createElement('div');
        row.className = 'hudRow' + (colorClass ? ' ' + colorClass : '');
        row.innerHTML =
            '<span class="hudColIdx">' + displayIndex + '</span>' +
            '<span class="hudColScore">' + score.toFixed(1) + '</span>' +
            '<span class="hudColTime">' + formatTime(time) + '</span>' +
            '<span class="copyIcon">📋</span>';

        const icon = row.querySelector('.copyIcon');
        row.addEventListener('click', function(e) {
            e.stopPropagation();
            if (!_copyCallback) return;
            const chromo = _copyCallback(copyIndex);
            if (!chromo) {
                // Нет DNA для этого слота — показываем ошибку вместо тишины
                _flashIcon(icon, copyIndex, '✗', 'err');
                return;
            }
            _copyToClipboard(Chromosome.serialize(chromo)).then(function(ok) {
                _flashIcon(icon, copyIndex, ok ? '✓' : '✗', ok ? 'ok' : 'err');
            });
        });

        return row;
    }

    function _flashIcon(icon, copyIndex, text, cls) {
        icon.textContent = text;
        icon.classList.add(cls);
        clearTimeout(_copyTimers[copyIndex]);
        _copyTimers[copyIndex] = setTimeout(function() {
            icon.textContent = '📋';
            icon.classList.remove('ok', 'err');
        }, 1500);
    }

    // Clipboard API требует secure context (https или localhost) и может
    // быть отклонён разрешением браузера — тогда fallback на execCommand.
    function _legacyCopy(text) {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.top = '-9999px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        let ok = false;
        try {
            ok = document.execCommand('copy');
        } catch (_) {
            ok = false;
        }
        document.body.removeChild(ta);
        return ok;
    }

    // Разрешается в true/false — никогда не reject
    function _copyToClipboard(text) {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            return navigator.clipboard.writeText(text).then(
                function() { return true; },
                function() { return _legacyCopy(text); }
            );
        }
        return Promise.resolve(_legacyCopy(text));
    }

    function saveRun(index, score, elapsedSec) {
        if (!_container) init();
        if (_runs.length >= _maxRuns) _runs.shift();
        _runs.push({ index: index, score: score, time: elapsedSec });

        _tableBody.innerHTML = '';
        for (let i = 0; i < _runs.length; i++) {
            _tableBody.appendChild(_createRow(i + 1, _runs[i].score, _runs[i].time, i, null));
        }
    }

    function showResults(indexed) {
        if (!_container) init();
        _tableBody.innerHTML = '';

        for (let i = 0; i < indexed.length; i++) {
            const item = indexed[i];
            let cls = null;
            if (item.isUnique) {
                cls = 'hudRowUnique';
            } else if (item.isElite) {
                cls = 'hudRowWinner';
            } else if (!item.hasOffspring) {
                cls = 'hudRowLoser';
            }
            _tableBody.appendChild(_createRow(i + 1, item.score, item.time, i, cls));
        }
    }

    function resetRuns() {
        _runs = [];
        if (_tableBody) _tableBody.innerHTML = '';
    }

    function setPause(paused) {
        if (_pauseEl) _pauseEl.style.display = paused ? 'block' : 'none';
    }

    function setCopyCallback(fn) {
        _copyCallback = fn;
    }

    let _lastGraphAvg = null;
    let _lastGraphMax = null;

    function drawGraphs(avgScores, maxScores) {
        // Данные меняются только на generationDone (main получает новые
        // массивы); перерисовывать график 60 раз в секунду — лишняя работа
        if (!_graphCtx || avgScores === _lastGraphAvg && maxScores === _lastGraphMax) return;
        _lastGraphAvg = avgScores;
        _lastGraphMax = maxScores;
        const ctx = _graphCtx;
        const w = _graphCanvas.width;
        const h = _graphCanvas.height;

        const padding = 5;
        const graphW = w - padding * 2;
        const graphH = h - padding * 2;

        ctx.clearRect(0, 0, w, h);
        if (avgScores.length < 2) return;

        // Без spread: при сотнях поколений аргументы Math.max могут
        // переполнить стек вызовов
        let maxVal = 1;
        for (let i = 0; i < maxScores.length; i++) {
            if (maxScores[i] > maxVal) maxVal = maxScores[i];
        }

        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.lineWidth = 1; 

        function drawLine(data, color) {
            ctx.beginPath();
            ctx.strokeStyle = color;
            
            for (let i = 0; i < data.length; i++) {
                const x = padding + (i / (data.length - 1)) * graphW;
                const y = (h - padding) - (data[i] / maxVal) * graphH;
                
                if (i === 0) ctx.moveTo(x, y);
                else ctx.lineTo(x, y);
            }
            ctx.stroke();
        }

        drawLine(avgScores, Theme.isDark() ? '#aaa' : 'black');
        drawLine(maxScores, Theme.isDark() ? '#f66' : 'red');
    }

    return { init: init, update: update, saveRun: saveRun, resetRuns: resetRuns, showResults: showResults, updateGeneration: updateGeneration, setPause: setPause, drawGraphs: drawGraphs, setCopyCallback: setCopyCallback };

})();
