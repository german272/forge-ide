// e2e fixture (stage 7, plugins runtime): `forgeTest.burn [ms]` keeps the plugin host busy inside this plugin's
// code, so a CPU profile recorded meanwhile attributes the time to forge-test.burner.
const vscode = require('vscode');

function spin(until) {
    let x = 0;
    while (Date.now() < until) {
        for (let i = 0; i < 1000; i++) {
            x += Math.sqrt(i + x % 7);
        }
    }
    return x;
}

exports.activate = function (context) {
    context.subscriptions.push(vscode.commands.registerCommand('forgeTest.burn', async ms => {
        const total = typeof ms === 'number' ? ms : 2000;
        const end = Date.now() + total;
        // Slices of 50 ms so the plugin host keeps answering RPC while it burns.
        while (Date.now() < end) {
            spin(Math.min(end, Date.now() + 50));
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        return total;
    }));
};
