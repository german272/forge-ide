import '../../../src/browser/style/search.css';
import { interfaces } from '@theia/core/shared/inversify';
import type { FindUi, OpenPopupOptions } from '../find-ui-api.js';
import { FindPopup } from './find-popup.js';
import { resolveFindServices } from './find-services.js';
import { FindWindow } from './find-window.js';
import { ReplaceService } from './replace-service.js';
import { SearchRunner } from './search-runner.js';

/** Entry of the lazily loaded UI: wires the popup, the Find window and the replace service. */
class FindUiImpl implements FindUi {

    protected readonly popup: FindPopup;
    protected readonly findWindow: FindWindow;

    constructor(container: interfaces.Container) {
        const services = resolveFindServices(container);
        const runner = new SearchRunner(services);
        const replaceService = new ReplaceService(services);
        this.findWindow = new FindWindow(services, runner, replaceService);
        this.popup = new FindPopup(services, runner, replaceService, this.findWindow);
    }

    openPopup(options: OpenPopupOptions): Promise<void> {
        return this.popup.open(options);
    }

    stepOccurrence(delta: 1 | -1): Promise<void> {
        return this.findWindow.stepOccurrence(delta);
    }

    hasOccurrences(): boolean {
        return this.findWindow.hasOccurrences();
    }
}

export function createFindUi(container: interfaces.Container): FindUi {
    return new FindUiImpl(container);
}
