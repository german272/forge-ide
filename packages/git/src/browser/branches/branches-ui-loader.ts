import { inject, injectable, interfaces } from '@theia/core/shared/inversify';
import { BranchesContainer, BranchesUi, OpenPopupOptions } from './branches-api.js';

/** Loads the branches UI chunk (popup, Push / Pull dialogs, operations) on first use. */
@injectable()
export class BranchesUiLoader {

    @inject(BranchesContainer) protected readonly container!: interfaces.Container;

    protected loading: Promise<BranchesUi> | undefined;
    protected loadedUi: BranchesUi | undefined;

    get loaded(): BranchesUi | undefined {
        return this.loadedUi;
    }

    load(): Promise<BranchesUi> {
        if (this.loading) {
            return this.loading;
        }
        const loading = import('./ui/branches-ui.js').then(module => {
            const ui = module.createBranchesUi(this.container);
            this.loadedUi = ui;
            return ui;
        });
        loading.catch(error => {
            console.error('Forge: could not load the branches UI', error);
            this.loading = undefined;
        });
        this.loading = loading;
        return loading;
    }

    async togglePopup(options: OpenPopupOptions): Promise<void> {
        const ui = await this.load();
        ui.togglePopup(options);
    }
}
