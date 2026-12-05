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
    };

    Camera.prototype.follow = function (x, y) {
        this.targetX = x;
        this.targetY = y + Config.CAMERA_Y_OFFSET;
    };

    Camera.prototype.updateCamera = function () {
        this.cameraX = this.targetX;
        this.cameraY += (this.targetY - this.cameraY) * Config.CAMERA_SMOOTH;
    };

    return { Camera: Camera };
})();
