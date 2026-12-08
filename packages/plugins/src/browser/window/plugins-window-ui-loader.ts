import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { PluginsWindowContainer, PluginsWindowUi } from './plugins-window-api.js';

/** Loads the Plugins window chunk (widget, catalog, install / enable operations) on first use. */
@injectable()
export class PluginsWindowUiLoader {

    @inject(PluginsWindowContainer) protected readonly container!: interfaces.Container;

    protected loading: Promise<PluginsWindowUi> | undefined;

    load(): Promise<PluginsWindowUi> {
        if (this.loading) {
            return this.loading;
        }
        const loading = import('./ui/plugins-window-ui.js').then(module => module.createPluginsWindowUi(this.container));
        loading.catch(error => {
            console.error('Forge: could not load the Plugins window', error);
            this.loading = undefined;
        });
        this.loading = loading;
        return loading;
    }
}
