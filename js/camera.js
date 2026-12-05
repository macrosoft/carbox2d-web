const Camera = (function () {
    'use strict';

    function Camera(canvas) {
        this.canvas = canvas;
        this.cameraX = 0;
        this.cameraY = 0;
        this.targetX = 0;
        this.targetY = 0;
        this.dpr = 1;
        this.w = 0;
        this.h = 0;
        this._lastTime = null;
        this.resize();
    }

    Camera.prototype.resize = function () {
        // DPR перечитываем при каждом resize: меняется при зуме браузера
        // и перетаскивании окна на монитор с другой плотностью пикселей
        this.dpr = window.devicePixelRatio || 1;
        this.w = window.innerWidth;
        this.h = window.innerHeight;
        this.canvas.width = Math.round(this.w * this.dpr);
        this.canvas.height = Math.round(this.h * this.dpr);
    };

    Camera.prototype.setCamera = function (x, y) {
        this.cameraX = x;
        this.cameraY = y;
        this.targetX = x;
        this.targetY = y;
        // После снапа отсчёт времени начинаем заново,
        // чтобы первый updateCamera не получил огромный dt
        this._lastTime = null;
    };

    Camera.prototype.follow = function (x, y) {
        this.targetX = x;
        this.targetY = y + Config.CAMERA_Y_OFFSET;
    };

    Camera.prototype.updateCamera = function () {
        const now = performance.now();
        if (this._lastTime === null) this._lastTime = now;
        let dt = (now - this._lastTime) / 1000;
        this._lastTime = now;
        if (dt > Config.MAX_DT) dt = Config.MAX_DT;

        // CAMERA_SMOOTH задан на кадр 1/60с — пересчитываем коэффициент
        // под фактический dt, чтобы сглаживание не зависело от FPS:
        // при 30 FPS alpha удваивается, при 144 FPS — уменьшается
        const alpha = 1 - Math.pow(1 - Config.CAMERA_SMOOTH, dt * 60);

        this.cameraX = this.targetX;
        this.cameraY += (this.targetY - this.cameraY) * alpha;
    };

    return { Camera: Camera };
})();
