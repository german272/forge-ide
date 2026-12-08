import { ContainerModule } from '@theia/core/shared/inversify';
import { ElectronMainApplication } from '@theia/core/lib/electron-main/electron-main-application';
import { ForgeElectronMainApplication } from './forge-electron-main-application.js';

export default new ContainerModule((bind, _unbind, _isBound, rebind) => {
    bind(ForgeElectronMainApplication).toSelf().inSingletonScope();
    rebind(ElectronMainApplication).toService(ForgeElectronMainApplication);
});
