import * as fs from 'fs';
import * as path from 'path';
import { app } from '@theia/core/electron-shared/electron';
import { ContainerModule } from '@theia/core/shared/inversify';
import { packagedEnvironment } from './packaged-environment.js';

/**
 * @forge/installer (stage 7): runtime of the packaged app, see docs/stage7-design.md «Инсталляторы».
 * The generated electron-main loads every electronMain module before `ElectronMainApplication.start()`, which
 * forks the backend with a copy of `process.env`: setting the variables while the module loads is early enough.
 * A no-op in the development app (`app.isPackaged` is false).
 */
export default new ContainerModule(() => {
    if (!app.isPackaged) {
        return;
    }
    const variables = packagedEnvironment({
        isPackaged: true,
        resourcesPath: process.resourcesPath,
        env: process.env,
        systemLocale: preferredLanguage(),
        localeExists: name => fs.existsSync(path.join('/usr/share/locale', name))
    });
    Object.assign(process.env, variables);
});

/** First preferred language of the user, e.g. `ru-RU` (`app.getSystemLocale()` is not available before `ready`). */
function preferredLanguage(): string | undefined {
    try {
        return app.getPreferredSystemLanguages()[0];
    } catch {
        return undefined;
    }
}
