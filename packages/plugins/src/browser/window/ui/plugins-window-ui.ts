import '../../../../src/browser/window/style/plugins-window.css';
import type { interfaces } from '@theia/core/shared/inversify';
import type { PluginsWindowUi } from '../plugins-window-api.js';
import { PluginOperations } from './plugin-operations.js';
import { PluginsCatalog } from './plugins-catalog.js';
import { resolvePluginsServices } from './plugins-services.js';
import { PluginsWidget } from './plugins-widget.js';

/** The lazy part of the Plugins window: one catalog and one operations queue per project view. */
export function createPluginsWindowUi(container: interfaces.Container): PluginsWindowUi {
    const services = resolvePluginsServices(container);
    const catalog = new PluginsCatalog(services);
    const operations = new PluginOperations(services, catalog);
    return {
        createWidget: () => new PluginsWidget(services, catalog, operations),
        installVsix: request => operations.installVsix(request),
        setEnabledGlobally: (id, enabled) => operations.setEnabledGlobally(id, enabled),
        uninstall: id => operations.uninstall(id)
    };
}
