// Forge IDE e2e fixture: one command (id from package.json, so renamed copies don't clash) that shows a notification.
const vscode = require('vscode');
const manifest = require('./package.json');

exports.activate = function activate(context) {
    const command = manifest.contributes.commands[0].command;
    context.subscriptions.push(vscode.commands.registerCommand(command, () =>
        vscode.window.showInformationMessage('Hello from the Forge fixture plugin')));
};

exports.deactivate = function deactivate() { };
