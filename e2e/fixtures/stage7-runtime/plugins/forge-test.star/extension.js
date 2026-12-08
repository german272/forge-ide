// e2e fixture (stage 7, plugins runtime): activates on `*`, does ~30 ms of CPU work and keeps ~2 MB alive,
// and reports when it activated (epoch and ms since the plugin host process started — independent of the profiler).
const vscode = require('vscode');

let info;

function burn(ms) {
    const end = Date.now() + ms;
    let x = 0;
    while (Date.now() < end) {
        x += Math.sqrt(x + 1);
    }
    return x;
}

exports.activate = function (context) {
    info = { activatedAt: Date.now(), hostUptimeAtActivate: performance.now(), hostStartedAt: performance.timeOrigin };
    burn(30);
    context.subscriptions.push({ dispose() { } });
    globalThis.__forgeTestStarKeep = new Array(250_000).fill('star');
    context.subscriptions.push(vscode.commands.registerCommand('forgeTest.star.info', () => info));
};
