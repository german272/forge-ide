// @ts-check
'use strict';
/**
 * Forge smoke-test driver (test-only VS Code extension, loaded by e2e/smoke through THEIA_PLUGINS).
 *
 * Playwright cannot call a frontend command with arguments (the palette passes none) nor read its result,
 * so this extension exposes a tiny HTTP endpoint on 127.0.0.1 inside the project's plugin host:
 *   POST /command    { command, args }  → vscode.commands.executeCommand(command, ...args)
 *   POST /open       { path }           → open the file in an editor
 *   POST /extensions                    → [{ id, version, isActive }] as the plugin host sees them
 *   POST /commands                      → ids of all registered commands (frontend ones included)
 *   POST /ping                          → { pid }
 * Every request carries the token from FORGE_SMOKE_DRIVER_TOKEN; the port is announced in
 * `$FORGE_SMOKE_DRIVER_DIR/driver-<pid>.json`. Without both variables the extension does nothing.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const vscode = require('vscode');

/** @param {unknown} value */
function toJson(value) {
    try {
        return JSON.stringify(value === undefined ? null : value);
    } catch {
        return JSON.stringify(String(value));
    }
}

/** @param {http.IncomingMessage} request */
function readBody(request) {
    return new Promise((resolve, reject) => {
        /** @type {Buffer[]} */
        const chunks = [];
        request.on('data', chunk => chunks.push(chunk));
        request.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            try {
                resolve(text ? JSON.parse(text) : {});
            } catch (error) {
                reject(error);
            }
        });
        request.on('error', reject);
    });
}

/**
 * @param {string} route
 * @param {any} body
 */
async function handle(route, body) {
    switch (route) {
        case '/ping':
            return { pid: process.pid };
        case '/command':
            return vscode.commands.executeCommand(String(body.command), ...(Array.isArray(body.args) ? body.args : []));
        case '/open': {
            const document = await vscode.workspace.openTextDocument(vscode.Uri.file(String(body.path)));
            await vscode.window.showTextDocument(document, { preview: false, preserveFocus: true });
            return { languageId: document.languageId };
        }
        case '/extensions':
            return vscode.extensions.all.map(extension => ({
                id: extension.id,
                version: extension.packageJSON && extension.packageJSON.version,
                isActive: extension.isActive
            }));
        case '/commands':
            return vscode.commands.getCommands(false);
        default:
            throw new Error(`Unknown route ${route}`);
    }
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
    const dir = process.env.FORGE_SMOKE_DRIVER_DIR;
    const token = process.env.FORGE_SMOKE_DRIVER_TOKEN;
    if (!dir || !token) {
        return;
    }
    const server = http.createServer((request, response) => {
        const reply = (/** @type {number} */ status, /** @type {string} */ json) => {
            response.writeHead(status, { 'Content-Type': 'application/json' });
            response.end(json);
        };
        if (request.method !== 'POST' || request.headers['x-forge-smoke-token'] !== token) {
            reply(403, toJson({ ok: false, error: 'forbidden' }));
            return;
        }
        readBody(request)
            .then(body => handle(request.url || '/', body))
            .then(result => reply(200, toJson({ ok: true, result })))
            .catch(error => reply(200, toJson({ ok: false, error: error instanceof Error ? (error.stack || error.message) : String(error) })));
    });
    server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        const port = address && typeof address === 'object' ? address.port : 0;
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, `driver-${process.pid}.json`);
        fs.writeFileSync(`${file}.tmp`, JSON.stringify({ port, pid: process.pid, startedAt: Date.now() }));
        fs.renameSync(`${file}.tmp`, file);
    });
    context.subscriptions.push({ dispose: () => server.close() });
}

function deactivate() { }

module.exports = { activate, deactivate };
