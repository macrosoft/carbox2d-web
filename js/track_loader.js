// Async track data loader — reads js/track_data.bin (Float32LE: x, y, angle per segment)
const TrackLoader = (function () {
    'use strict';

    function load() {
        return fetch('js/track_data.bin')
            .then(function (resp) {
                if (!resp.ok) throw new Error('track_data.bin: HTTP ' + resp.status);
                return resp.arrayBuffer();
            })
            .then(function (buffer) {
                if (buffer.byteLength === 0 || buffer.byteLength % 4 !== 0) {
                    throw new Error('track_data.bin: size ' + buffer.byteLength + ' is not a multiple of 4 bytes');
                }
                const data = new Float32Array(buffer);
                if (data.length === 0 || data.length % 3 !== 0) {
                    throw new Error('track_data.bin: ' + data.length + ' floats is not a multiple of 3 (x, y, angle)');
                }
                return { count: data.length / 3, data: data };
            });
    }
    return { load: load };
})();
