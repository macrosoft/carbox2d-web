// Простейший статический сервер для локальной проверки (node tools/serve.js)
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PORT = process.env.PORT || 8080;

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.bin': 'application/octet-stream',
    '.json': 'application/json',
    '.ico': 'image/x-icon'
};

http.createServer(function (req, res) {
    let urlPath;
    try {
        urlPath = decodeURIComponent(req.url.split('?')[0]);
    } catch (_) {
        res.writeHead(400);
        return res.end('Bad request');
    }
    if (urlPath === '/') urlPath = '/index.html';

    const filePath = path.normalize(path.join(ROOT, urlPath));
    if (!filePath.startsWith(ROOT)) {
        res.writeHead(403);
        return res.end('Forbidden');
    }

    fs.readFile(filePath, function (err, data) {
        if (err) {
            res.writeHead(404);
            return res.end('Not found: ' + urlPath);
        }
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME[ext] || 'application/octet-stream',
            // no-cache: правки js/bin подхватываются сразу без Ctrl+F5
            'Cache-Control': 'no-store'
        });
        res.end(data);
    });
}).listen(PORT, function () {
    console.log('serving ' + ROOT + ' at http://localhost:' + PORT);
});
