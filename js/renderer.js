const Renderer = (function () {
    'use strict';

    // Палитра зависит только от темы: кэшируем, чтобы не аллоцировать
    // объект на каждый вызов (в draw() это десятки раз за кадр)
    let _paletteCache = null;
    let _paletteDark = null;

    function _getColors() {
        const dark = Theme.isDark();
        if (_paletteCache && _paletteDark === dark) return _paletteCache;
        const palette = dark ? _darkPalette() : _lightPalette();
        _paletteCache = palette;
        _paletteDark = dark;
        return palette;
    }

    function _darkPalette() {
        return {
            bg:         '#1a1a2e',
            gridMinor:  '#2a2a4a',
            gridMajor:  '#ff66b2',
            track:      'rgba(100,100,150,0.6)',
            line:       '#bbb',
            stroke:     '#ddd',
            parentBg:   'rgba(30,30,60,0.8)',
            parentEdge: '#555'
        };
    }

    function _lightPalette() {
        return {
            bg:         '#FFFFC8',
            gridMinor:  '#CCCCCC',
            gridMajor:  '#FF0080',
            track:      'rgba(0, 0, 0, 0.5)',
            line:       '#1a1a1a',
            stroke:     '#000',
            parentBg:   'rgba(255,255,200,0.7)',
            parentEdge: '#888'
        };
    }

    const GRID_STEP    = 1;
    const GRID_MAJOR_X = 100;
    const GRID_MAJOR_Y = 20;
    let _trackCount = 0;
    let _trackData = null;

    function setTrackData(track) {
        _trackCount = track.count;
        _trackData = track.data;
    }

    // Статичная геометрия зависит только от хромосомы, которая после
    // создания не мутируется (гены/цвета). Кэшируем по идентичности
    // объекта: раньше getCarGeometry() декодировал хромосому каждый кадр.
    const _geometryCache = new WeakMap();
    function cachedGeometry(chromo) {
        let geom = _geometryCache.get(chromo);
        if (!geom) {
            geom = CarBuilder.getCarGeometry(chromo);
            _geometryCache.set(chromo, geom);
        }
        return geom;
    }

    function Renderer(canvas) {
        this.canvas = canvas;
        this.ctx    = canvas.getContext('2d');
        this.flagPos = null;
        this.camera = new Camera.Camera(canvas);
        this.resize();
    }

    Renderer.prototype.setCamera = function (x, y) {
        this.camera.setCamera(x, y);
    };

    Renderer.prototype.resize = function () {
        this.camera.resize();
        this.ctx.setTransform(this.camera.dpr, 0, 0, this.camera.dpr, 0, 0);
    };

    Renderer.prototype.follow = function (x, y) {
        this.camera.follow(x, y);
    };

    Renderer.prototype.setFlagPos = function (pos) {
        // Снапшоты приходят новым объектом каждый кадр — сравниваем по x
        if (this.flagPos && pos && this.flagPos.x === pos.x) return;
        this.flagPos = pos;
        // groundY зависит только от wx — считаем один раз при смене позиции, а не каждый кадр
        this.flagGroundY = pos ? findGroundY(pos.x) : null;
    };

    Renderer.prototype.drawLightChassis = function (geometry, x, y, scale, angle) {
        const ctx = this.ctx;
        const sx = x * scale;
        const sy = -y * scale;

        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(-angle);

        if (geometry.wheels) {
            geometry.wheels.forEach(function(wheel) {
                if (!wheel) return;
                const wx = wheel.pos.x * scale;
                const wy = -wheel.pos.y * scale;
                const wr = wheel.radius * scale;

                ctx.save();
                ctx.translate(wx, wy);
                ctx.rotate(-wheel.angle);
                ctx.beginPath();
                ctx.arc(0, 0, wr, 0, 2 * Math.PI);
                ctx.fillStyle = _getColors().track;
                ctx.fill();
                ctx.strokeStyle = _getColors().stroke;
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.restore();
            });
        }

        if (geometry.wheels) {
            geometry.wheels.forEach(function(wheel, idx) {
                if (!wheel) return;
                const ax = wheel.pos.x * scale;
                const ay = -wheel.pos.y * scale;
                const axleColor = geometry.axleColors && geometry.axleColors[idx] ? geometry.axleColors[idx] : 'rgb(128,128,128)';

                ctx.save();
                ctx.translate(ax, ay);
                ctx.rotate(-wheel.angle);
                ctx.fillStyle = axleColor;
                ctx.strokeStyle = axleColor;
                ctx.lineWidth = 1;
                ctx.fillRect(-0.2 * scale, -0.05 * scale, 0.4 * scale, 0.1 * scale);
                ctx.strokeRect(-0.2 * scale, -0.05 * scale, 0.4 * scale, 0.1 * scale);
                ctx.restore();
            });
        }

        const vVerts = geometry.vertices;
        const vSegColors = geometry.colors;
        const vNUM = vSegColors ? vSegColors.length : 8;
        ctx.lineWidth = 1;
        ctx.lineJoin = 'round';

        for (let i = 0; i < vNUM; i++) {
            const vv0 = vVerts[0];
            const vv1 = vVerts[i + 1];
            const vv2 = vVerts[(i + 2) > vNUM ? 1 : i + 2];
            const vCol = vSegColors[i] || 'rgb(128,128,128)';
            ctx.beginPath();
            ctx.moveTo(vv0[0] * scale, -vv0[1] * scale);
            ctx.lineTo(vv1[0] * scale, -vv1[1] * scale);
            ctx.lineTo(vv2[0] * scale, -vv2[1] * scale);
            ctx.closePath();
            ctx.fillStyle = vCol.replace('rgb', 'rgba').replace(')', ',' + Config.RGBA_ALPHA + ')');
            ctx.fill();
            ctx.strokeStyle = vCol;
            ctx.stroke();
        }

        ctx.restore();
    };

    // state — снапшот из physics worker'а (см. buildSnapshot в physics_worker.js),
    // chromo — хромосома текущей машины (статичная геометрия через CarBuilder).
    Renderer.prototype.draw = function (state, chromo, parentChromos) {
        // Resize не вызываем каждый кадр без необходимости: присваивание
        // canvas.width/height в Camera.resize() приводит к reallocation буфера
        // и сбросу состояния ctx. Проверяем только фактические изменения:
        // размер окна, DPR (зум браузера, смена монитора) — дёшево, без аллокаций.
        const dpr = window.devicePixelRatio || 1;
        if (this.camera.dpr !== dpr
            || this.camera.w !== window.innerWidth
            || this.camera.h !== window.innerHeight) {
            this.resize();
        }
        this.camera.updateCamera();

        const ctx   = this.ctx,
              w     = this.camera.w,
              h     = this.camera.h,
              camX  = this.camera.cameraX,
              camY  = this.camera.cameraY,
              scale = Config.CAMERA_SCALE;

        const cx = camX * scale;
        const cy = camY * scale;

        const toX = function (wx) { return wx * scale - cx + w / 2; };
        const toY = function (wy) { return -wy * scale + cy + h / 2; };

        ctx.fillStyle = _getColors().bg;
        ctx.fillRect(0, 0, w, h);

        // w/h — пиксели, camX/camY — мировые единицы: полуширину экрана
        // обязательно делим на scale, иначе сетка рисовалась по всему
        // диапазону ±960 мировых единиц вместо видимых ±(w/2)/scale
        const worldLeft   = Math.floor((camX - w / 2 / scale) / GRID_STEP) * GRID_STEP;
        const worldRight  = Math.ceil((camX + w / 2 / scale) / GRID_STEP) * GRID_STEP;
        const worldBottom = Math.floor((camY - h / 2 / scale) / GRID_STEP) * GRID_STEP;
        const worldTop    = Math.ceil((camY + h / 2 / scale) / GRID_STEP) * GRID_STEP;

        ctx.lineWidth = 0.5;

        for (let gx = worldLeft; gx <= worldRight; gx += GRID_STEP) {
            const sx = toX(gx);
            ctx.strokeStyle = (gx % GRID_MAJOR_X === 0) ? _getColors().gridMajor : _getColors().gridMinor;
            ctx.beginPath();
            ctx.moveTo(sx, 0);
            ctx.lineTo(sx, h);
            ctx.stroke();
        }

        for (let gy = worldBottom; gy <= worldTop; gy += GRID_STEP) {
            const sy = toY(gy);
            ctx.strokeStyle = (gy % GRID_MAJOR_Y === 0) ? _getColors().gridMajor : _getColors().gridMinor;
            ctx.beginPath();
            ctx.moveTo(0, sy);
            ctx.lineTo(w, sy);
            ctx.stroke();
        }

        ctx.lineWidth = 0.5;
        ctx.strokeStyle = _getColors().line;

        drawRotRect(ctx, toX, toY, scale, -513, 0, 0, 10, Config.TRACK_THICK);

        // Кэшируем палитру один раз на кадр вместо вызова _getColors()
        // внутри каждого drawRotRect
        const colors = _getColors();
        for (let i = 0; i < _trackCount; i++) {
            const base = i * 3;
            const tx = _trackData[base];
            // Пропускаем сегменты вне видимой области: повёрнутый сегмент длиной
            // 2*TRACK_HALF_W + 2*TRACK_THICK, поэтому запас = обе суммы
            if (tx < worldLeft - Config.TRACK_HALF_W - Config.TRACK_THICK
                || tx > worldRight + Config.TRACK_HALF_W + Config.TRACK_THICK) {
                continue;
            }
            drawRotRect(ctx, toX, toY, scale, tx, _trackData[base + 1], _trackData[base + 2], Config.TRACK_HALF_W, Config.TRACK_THICK, colors);
        }

        if (this.flagPos) {
            drawFlag(ctx, toX, toY, scale, this.flagPos.x, this.flagGroundY);
        }

        if (state && chromo) {
            const geometry = cachedGeometry(chromo);
            this.drawChassis(state, geometry, toX, toY, scale);
            this.drawSparks(state.sparks, toX, toY, scale);
        }

        if (parentChromos && parentChromos.length > 0) {
            const frameW = 120;
            const frameH = 120;
            const frameX = w - frameW - 20;
            const frameY = h - frameH - 20;
            const pScale = 12;
            const self = this;

            parentChromos.forEach(function(pc, idx) {
                const px = frameX - idx * (frameW + 10);
                const py = frameY;
                ctx.fillStyle = _getColors().parentBg;
                ctx.fillRect(px, py, frameW, frameH);
                ctx.strokeStyle = _getColors().parentEdge;
                ctx.lineWidth = 1;
                ctx.strokeRect(px, py, frameW, frameH);

                const geom = cachedGeometry(pc);
                ctx.save();
                ctx.translate(px + frameW / 2, py + frameH / 2);
                self.drawLightChassis(geom, 0, 0, pScale, 0);
                ctx.restore();
            });
        }
    };

    Renderer.prototype.drawChassis = function (state, geometry, toX, toY, scale) {
        const ctx = this.ctx;

        // Обломки (сломанные сегменты, части колёс) — мировые полигоны из снапшота
        for (let d = 0; d < state.debris.length; d++) {
            const piece = state.debris[d];
            const fill = piece.c.replace('rgb', 'rgba').replace(')', ',' + Config.RGBA_ALPHA + ')');
            for (let p = 0; p < piece.polys.length; p++) {
                drawWorldPoly(ctx, toX, toY, scale, piece.polys[p], fill, piece.c);
            }
        }

        // Колёса — круги в мировых координатах
        for (let i = 0; i < state.wheels.length; i++) {
            const w = state.wheels[i];
            if (!w) continue;
            const wr = (geometry.wheels[i] ? geometry.wheels[i].radius : 0.3) * scale;

            ctx.save();
            ctx.translate(toX(w.x), toY(w.y));
            ctx.rotate(-w.a);

            ctx.beginPath();
            ctx.arc(0, 0, wr, 0, 2 * Math.PI);
            ctx.fillStyle = _getColors().track;
            ctx.fill();
            ctx.strokeStyle = _getColors().stroke;
            ctx.lineWidth = 1;
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(wr, 0);
            ctx.stroke();

            ctx.restore();
        }

        // Оси — текущие fixture'ы как мировые полигоны (после слома вместо
        // одной оси два обломка; worker присылает фактические вершины)
        for (let i = 0; i < state.wheels.length; i++) {
            const w = state.wheels[i];
            if (!w) continue;
            const axleColor = geometry.axleColors && geometry.axleColors[i] ? geometry.axleColors[i] : 'rgb(128,128,128)';
            ctx.lineWidth = 1;
            for (let p = 0; p < w.polys.length; p++) {
                drawWorldPoly(ctx, toX, toY, scale, w.polys[p], axleColor, axleColor);
            }
        }

        // Шасси в локальном пространстве: треугольники сегментов + mount-болты
        const pos = state.chassis;
        ctx.save();
        ctx.translate(toX(pos.x), toY(pos.y));
        ctx.rotate(-pos.a);

        ctx.lineWidth = 1.5;

        const verts = geometry.vertices;
        const segColors = geometry.colors;
        const NUM = Config.NUM_SEGMENTS;

        const centerX = verts[0][0] * scale;
        const centerY = -verts[0][1] * scale;

        ctx.lineJoin = 'round';

        for (let i = 0; i < NUM; i++) {
            if (state.broken[i]) continue;
            const v1 = verts[i + 1];
            const v2 = verts[(i + 2) > NUM ? 1 : i + 2];
            const col = segColors[i] || 'rgb(128,128,128)';

            ctx.beginPath();
            ctx.moveTo(centerX, centerY);
            ctx.lineTo(v1[0] * scale, -v1[1] * scale);
            ctx.lineTo(v2[0] * scale, -v2[1] * scale);
            ctx.closePath();
            ctx.fillStyle = col.replace('rgb', 'rgba').replace(')', ',' + Config.RGBA_ALPHA + ')');
            ctx.fill();
            ctx.strokeStyle = col;
            ctx.stroke();
        }

        // Mount-фикстуры детерминированы хромосомой: бокс у точки крепления,
        // повёрнутый на угол оси. Рисуем только для живых колёс.
        for (let i = 0; i < geometry.wheels.length; i++) {
            const gw = geometry.wheels[i];
            if (!gw) continue;
            if (!state.wheels[i] || !state.wheels[i].active) continue;
            const mountCol = geometry.axleColors && geometry.axleColors[i] ? geometry.axleColors[i] : 'rgb(128,128,128)';
            const hw = Config.MOUNT_BOX_HW * scale;
            const hh = Config.MOUNT_BOX_HH * scale;

            ctx.save();
            ctx.translate(gw.pos.x * scale, -gw.pos.y * scale);
            ctx.rotate(-gw.angle);
            ctx.fillStyle = mountCol.replace('rgb', 'rgba').replace(')', ',' + Config.RGBA_ALPHA + ')');
            ctx.strokeStyle = mountCol;
            ctx.fillRect(-hw, -hh, hw * 2, hh * 2);
            ctx.strokeRect(-hw, -hh, hw * 2, hh * 2);
            ctx.restore();
        }

        ctx.restore();
    };

    Renderer.prototype.drawSparks = function (sparks, toX, toY, scale) {
        const ctx = this.ctx;
        for (let i = 0; i < sparks.length; i++) {
            const s = sparks[i];
            const fill = s.c.replace('rgb', 'rgba').replace(')', ',' + Config.RGBA_ALPHA + ')');
            for (let p = 0; p < s.polys.length; p++) {
                drawWorldPoly(ctx, toX, toY, scale, s.polys[p], fill, null);
            }
        }
    };

    function findGroundY(wx) {
        let groundY = null;
        for (let i = 0; i < _trackCount; i++) {
            const base = i * 3;
            const cx = _trackData[base];
            const cy = _trackData[base + 1];
            const ca = _trackData[base + 2];
            const cosA = Math.cos(ca);
            const sinA = Math.sin(ca);
            const x1 = cx - cosA * Config.TRACK_HALF_W - sinA * Config.TRACK_THICK;
            const x2 = cx + cosA * Config.TRACK_HALF_W - sinA * Config.TRACK_THICK;
            if (wx >= Math.min(x1, x2) && wx <= Math.max(x1, x2)) {
                const lx = Math.abs(cosA) > 1e-8
                    ? (wx - cx + sinA * Config.TRACK_THICK) / cosA
                    : 0;
                const wy2 = cy + sinA * lx + cosA * Config.TRACK_THICK;
                if (groundY === null || wy2 > groundY) {
                    groundY = wy2;
                }
            }
        }

        if (groundY === null) {
            let bestDist = Infinity;
            for (let i = 0; i < _trackCount; i++) {
                const base = i * 3;
                const d = Math.abs(wx - _trackData[base]);
                if (d < bestDist) {
                    bestDist = d;
                    const ca = _trackData[base + 2];
                    groundY = _trackData[base + 1] + Math.cos(ca) * Config.TRACK_THICK;
                }
            }
        }
        return groundY;
    }

    function drawFlag(ctx, toX, toY, scale, wx, groundY) {
        if (groundY === null) return;
        const bx = toX(wx);
        const by = toY(groundY);
        const poleH = 0.9 * scale;
        const topY = by - poleH;
        const fw = 0.625 * scale;
        const fh = 0.5 * scale;
        const notch = fw * 0.3;

        ctx.strokeStyle = '#ff0000';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(bx - fw, topY);
        ctx.lineTo(bx - fw + notch, topY + fh / 2);
        ctx.lineTo(bx - fw, topY + fh);
        ctx.lineTo(bx, topY + fh);
        ctx.lineTo(bx, topY);
        ctx.closePath();
        ctx.stroke();

        ctx.strokeStyle = _getColors().stroke;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(bx, by);
        ctx.lineTo(bx, topY);
        ctx.stroke();
    }

    // Рисует замкнутый полигон из плоского массива мировых вершин [x0,y0,x1,y1,...]
    // (снапшот worker'а) в screen-space. fillColor/strokeColor — null, если
    // соответствующая обводка/заливка не нужна.
    function drawWorldPoly(ctx, toX, toY, scale, verts, fillColor, strokeColor) {
        ctx.beginPath();
        ctx.moveTo(toX(verts[0]), toY(verts[1]));
        for (let v = 2; v < verts.length; v += 2) {
            ctx.lineTo(toX(verts[v]), toY(verts[v + 1]));
        }
        ctx.closePath();
        if (fillColor) {
            ctx.fillStyle = fillColor;
            ctx.fill();
        }
        if (strokeColor) {
            ctx.strokeStyle = strokeColor;
            ctx.stroke();
        }
    }

    function drawRotRect(ctx, toX, toY, scale, x, y, angle, hw, hh, colors) {
        colors = colors || _getColors();
        const sx = toX(x);
        const sy = toY(y);
        const rw = hw * 2 * scale;
        const rh = hh * 2 * scale;

        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(-angle);
        ctx.fillStyle   = colors.track;
        ctx.fillRect(-hw * scale, -hh * scale, rw, rh);
        ctx.strokeRect(-hw * scale, -hh * scale, rw, rh);
        ctx.restore();
    }

    return { setTrackData: setTrackData, Renderer: Renderer };

})();
