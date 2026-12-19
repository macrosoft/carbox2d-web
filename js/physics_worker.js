// Physics worker: вся симуляция (planck.js + world + эволюция) живёт здесь.
// Таймерные события внутри DedicatedWorker не троттлятся браузером,
// поэтому симуляция идёт в реальном времени даже при скрытой вкладке.
//
// Протокол (main → worker):
//   {type:'init', track}          — загрузить трассу, запустить поколение 0
//   {type:'sync'}                 — запросить снапшот состояния (шлётся с каждого rAF)
//   {type:'pause' | 'resume'}     — пауза симуляции
//   {type:'replaceCar', chromo}   — подменить хромосому в слоте (paste DNA)
//
// Протокол (worker → main):
//   {type:'snapshot', state}              — состояние мира для рендеринга/HUD
//   {type:'population', population}       — состав популяции (копия DNA из HUD)
//   {type:'carStarted', carIndex, generation, chromo}
//   {type:'carFinished', carIndex, score, time}
//   {type:'generationDone', generation, avgScores, maxScores, prevIndexed, population}
//   {type:'error', message}
'use strict';

importScripts(
    'planck.min.js',
    'config.js',
    'prng.js',
    'car_builder.js',
    'car_factory.js',
    'chromosome.js',
    'evolution.js',
    'world.js'
);

const TICK_MS = 4;
// Ограничение catch-up после долгой заморозки (сон системы, debugger).
// В реальном времени worker не троттлится, так что это только страховка
// от death spiral, если физика на время не успевает за реальным временем.
const MAX_CATCHUP = 2.0;

let _world = null;
let _population = [];
let _results = [];
let _carIndex = 0;
let _generation = 0;
let _avgScores = [0];
let _maxScores = [0];
let _paused = false;
let _flagPos = null;
let _bestDist = 0;
let _lastTick = 0;
let _acc = 0;
let _tickTimer = 0;

function post(msg) {
    self.postMessage(msg);
}

// Фатальная ошибка симуляции: без остановки интервала tick() падал бы
// каждые 4 мс и спамил ошибками, а мир остался бы в сломанном состоянии.
function fatal(err) {
    if (_tickTimer) {
        clearInterval(_tickTimer);
        _tickTimer = 0;
    }
    post({ type: 'error', message: 'Simulation halted: ' + String((err && err.stack) || err) });
}

// Локальные вершины shape → плоский Float32Array мировых координат [x0,y0,x1,y1,...]
function worldVerts(shape, body) {
    const src = shape.m_vertices;
    if (!src) return null;
    const out = new Float32Array(src.length * 2);
    for (let i = 0; i < src.length; i++) {
        const p = body.getWorldPoint(src[i]);
        out[i * 2] = p.x;
        out[i * 2 + 1] = p.y;
    }
    return out;
}

function bodyPolys(body) {
    const polys = [];
    let fix = body.getFixtureList();
    while (fix) {
        const verts = worldVerts(fix.getShape(), body);
        if (verts) polys.push(verts);
        fix = fix.getNext();
    }
    return polys;
}

function buildSnapshot() {
    const chassis = _world.chassis;
    const pos = chassis.getPosition();

    const broken = [];
    for (let i = 0; i < Config.NUM_SEGMENTS; i++) {
        broken.push(!chassis.segFixtures[i]);
    }

    const wheels = [];
    for (let i = 0; i < chassis.wheels.length; i++) {
        const w = chassis.wheels[i];
        if (!w) {
            wheels.push(null);
            continue;
        }
        const wp = w.body.getPosition();
        wheels.push({
            active: chassis.wheelActive[i],
            x: wp.x,
            y: wp.y,
            a: w.body.getAngle(),
            polys: chassis.axles[i] ? bodyPolys(chassis.axles[i]) : []
        });
    }

    const debris = [];
    for (let i = 0; i < chassis.debris.length; i++) {
        debris.push({ polys: bodyPolys(chassis.debris[i].body), c: chassis.debris[i].color });
    }

    const sparks = [];
    for (let i = 0; i < _world.sparks.length; i++) {
        sparks.push({ polys: bodyPolys(_world.sparks[i].body), c: _world.sparks[i].color });
    }

    return {
        generation: _generation,
        carIndex: _carIndex,
        score: _world.getScore(),
        speed: _world.getSpeed(),
        mass: _world.getMass(),
        torque: _world.getTorque(),
        time: _world.getTime(),
        remaining: _world.getRemainingTime(),
        chassis: { x: pos.x, y: pos.y, a: chassis.getAngle() },
        broken: broken,
        wheels: wheels,
        debris: debris,
        sparks: sparks,
        flag: _flagPos
    };
}

function startCar() {
    _world.reset(_population[_carIndex]);
    post({ type: 'carStarted', carIndex: _carIndex, generation: _generation, chromo: _population[_carIndex] });
}

function finishGeneration() {
    const stats = Evolution.calcStats(_results);
    _avgScores.push(stats.avg);
    _maxScores.push(stats.max);
    _generation++;

    const evo = Evolution.nextGeneration(_population, _results);
    _population = evo.population;
    _results = [];
    _carIndex = 0;
    _flagPos = null;
    _bestDist = 0;

    post({
        type: 'generationDone',
        generation: _generation,
        avgScores: _avgScores,
        maxScores: _maxScores,
        prevIndexed: evo.prevIndexed,
        population: _population
    });
    startCar();
}

function finishCar() {
    const score = _world.getScore();
    const time = _world.getTime();
    post({ type: 'carFinished', carIndex: _carIndex, score: score, time: time });

    _results.push({ score: score, time: time });
    if (_world.furthestPos && score > _bestDist) {
        _bestDist = score;
        _flagPos = { x: _world.furthestPos.x, y: _world.furthestPos.y };
    }

    _carIndex++;
    if (_carIndex >= Config.POPULATION_SIZE) {
        finishGeneration();
    } else {
        startCar();
    }
}

function tick() {
    try {
        const now = performance.now();
        _acc += (now - _lastTick) / 1000;
        _lastTick = now;
        // На паузе accumulator сбрасываем, иначе после снятия паузы
        // будет burst из MAX_CATCHUP шагов одним тиком
        if (_paused) { _acc = 0; return; }
        if (_acc > MAX_CATCHUP) _acc = MAX_CATCHUP;

        // Важно: floor + остаток, а не round — при тике 4мс шаг 1/60с даёт
        // 0.24 шага, и round() потерял бы дробную часть каждый тик forever.
        const steps = Math.floor(_acc / Config.TIME_STEP);
        _acc -= steps * Config.TIME_STEP;
        for (let i = 0; i < steps; i++) {
            _world.step();
            if (_world.isStopped()) {
                _acc = 0;
                finishCar();
                break;
            }
        }
    } catch (err) {
        fatal(err);
    }
}

function init(track) {
    // Повторный init не должен плодить второй интервал tick()
    if (_tickTimer) {
        clearInterval(_tickTimer);
        _tickTimer = 0;
        _acc = 0;
    }
    World.load(track);
    _population = Evolution.generateInitialPopulation();
    _world = new World.World(_population[0]);
    // Main thread не имеет доступа к популяции, а копия DNA из таблицы HUD
    // работает уже на поколении 0 — шлём состав сразу, до carStarted.
    post({ type: 'population', population: _population });
    post({ type: 'carStarted', carIndex: 0, generation: 0, chromo: _population[0] });
    _lastTick = performance.now();
    _tickTimer = setInterval(tick, TICK_MS);
}

function replaceCar(chromo) {
    if (!_world || _population.length === 0) return; // ещё нет init
    chromo.parents = null;
    const targetIdx = _carIndex + 1 < Config.POPULATION_SIZE ? _carIndex + 1 : _carIndex;
    _population[targetIdx] = chromo;
    post({ type: 'population', population: _population });
    // Если вставили в слот текущей (последней) машины — мир пересобираем.
    // carStarted отправляем, чтобы main снапнул камеру на новую машину.
    if (targetIdx === _carIndex && _world) {
        startCar();
    }
}

self.onmessage = function (e) {
    const msg = e.data;
    try {
        switch (msg.type) {
            case 'init':
                init(msg.track);
                break;
            case 'sync':
                if (_world) post({ type: 'snapshot', state: buildSnapshot() });
                break;
            case 'pause':
                _paused = true;
                break;
            case 'resume':
                _paused = false;
                break;
            case 'replaceCar':
                replaceCar(msg.chromo);
                break;
        }
    } catch (err) {
        // Исключение уже отправлено мейну; повторный throw сюда ничего не
        // добавляет (сообщение потеряно), а для init() означал бы заведомо
        // мёртвый воркер без предупреждения.
        post({ type: 'error', message: String((err && err.stack) || err) });
    }
};