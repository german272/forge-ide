/** Minimal event emitter (the core does not depend on Theia). */
export class Emitter<T> {

    protected readonly listeners = new Set<(event: T) => void>();

    /** Subscribes; returns the unsubscribe function. */
    on(listener: (event: T) => void): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    fire(event: T): void {
        for (const listener of [...this.listeners]) {
            try {
                listener(event);
            } catch (error) {
                console.error('Forge git: event listener failed', error);
            }
        }
    }

    dispose(): void {
        this.listeners.clear();
    }
}
