/** Most recent first, without duplicates, capped. Used for the search field (Alt+↓) and the file mask. */
export class QueryHistory {

    protected entries: string[];

    constructor(entries: readonly string[] = [], readonly limit = 20) {
        this.entries = [];
        for (const entry of entries) {
            if (typeof entry === 'string' && entry.length > 0 && !this.entries.includes(entry) && this.entries.length < limit) {
                this.entries.push(entry);
            }
        }
    }

    get items(): readonly string[] {
        return this.entries;
    }

    get latest(): string | undefined {
        return this.entries[0];
    }

    /** Moves (or adds) an entry to the front. Returns whether anything changed. */
    add(entry: string): boolean {
        if (entry.trim().length === 0 || this.entries[0] === entry) {
            return false;
        }
        this.entries = [entry, ...this.entries.filter(item => item !== entry)].slice(0, this.limit);
        return true;
    }

    remove(entry: string): void {
        this.entries = this.entries.filter(item => item !== entry);
    }

    /** Parses what `JSON.stringify(history.items)` stored; anything else gives an empty history. */
    static parse(raw: string | null | undefined, limit = 20): QueryHistory {
        if (!raw) {
            return new QueryHistory([], limit);
        }
        try {
            const value: unknown = JSON.parse(raw);
            return new QueryHistory(Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [], limit);
        } catch {
            return new QueryHistory([], limit);
        }
    }
}
