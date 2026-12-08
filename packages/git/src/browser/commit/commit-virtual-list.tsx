import * as React from '@theia/core/shared/react';

export interface CommitVirtualListProps {
    readonly count: number;
    readonly rowHeight: number;
    readonly renderRow: (index: number) => React.ReactNode;
    /** Keeps this row in view whenever it changes. */
    readonly revealIndex?: number;
    readonly className?: string;
    readonly onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
    readonly onContextMenu?: (event: React.MouseEvent<HTMLDivElement>) => void;
    readonly onFocus?: () => void;
    readonly onDragOver?: (event: React.DragEvent<HTMLDivElement>) => void;
    readonly onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
    readonly onDragLeave?: (event: React.DragEvent<HTMLDivElement>) => void;
    readonly listRef?: React.Ref<HTMLDivElement>;
    readonly ariaLabel?: string;
    readonly ariaActiveDescendant?: string;
}

const OVERSCAN = 8;

/** Fixed-height virtualized tree list: only the rows in view (plus a few) are in the DOM. */
export function CommitVirtualList(props: CommitVirtualListProps): React.ReactElement {
    const container = React.useRef<HTMLDivElement | null>(null);
    const [scrollTop, setScrollTop] = React.useState(0);
    const [height, setHeight] = React.useState(0);

    const setRef = React.useCallback((node: HTMLDivElement | null) => {
        container.current = node;
        const ref = props.listRef;
        if (typeof ref === 'function') {
            ref(node);
        } else if (ref) {
            (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
        }
    }, [props.listRef]);

    React.useLayoutEffect(() => {
        const node = container.current;
        if (!node) {
            return undefined;
        }
        setHeight(node.clientHeight);
        const observer = new ResizeObserver(() => setHeight(node.clientHeight));
        observer.observe(node);
        return () => observer.disconnect();
    }, []);

    React.useLayoutEffect(() => {
        const node = container.current;
        const index = props.revealIndex;
        if (!node || index === undefined || index < 0) {
            return;
        }
        const top = index * props.rowHeight;
        if (top < node.scrollTop) {
            node.scrollTop = top;
        } else if (top + props.rowHeight > node.scrollTop + node.clientHeight) {
            node.scrollTop = top + props.rowHeight - node.clientHeight;
        }
    }, [props.revealIndex, props.rowHeight]);

    React.useLayoutEffect(() => {
        const node = container.current;
        if (node && node.scrollTop > Math.max(0, props.count * props.rowHeight - node.clientHeight)) {
            node.scrollTop = Math.max(0, props.count * props.rowHeight - node.clientHeight);
            setScrollTop(node.scrollTop);
        }
    }, [props.count, props.rowHeight]);

    const first = Math.max(0, Math.floor(scrollTop / props.rowHeight) - OVERSCAN);
    const visible = Math.ceil((height || 600) / props.rowHeight) + OVERSCAN * 2;
    const last = Math.min(props.count, first + visible);
    const rows: React.ReactNode[] = [];
    for (let index = first; index < last; index++) {
        rows.push(
            <div key={index} className='forge-commit-virtual-row' style={{ transform: `translateY(${index * props.rowHeight}px)`, height: props.rowHeight }}>
                {props.renderRow(index)}
            </div>
        );
    }
    return (
        <div
            ref={setRef}
            className={`forge-commit-list ${props.className ?? ''}`}
            tabIndex={0}
            role='tree'
            aria-label={props.ariaLabel}
            aria-multiselectable={true}
            aria-activedescendant={props.ariaActiveDescendant}
            onKeyDown={props.onKeyDown}
            onContextMenu={props.onContextMenu}
            onFocus={props.onFocus}
            onDragOver={props.onDragOver}
            onDrop={props.onDrop}
            onDragLeave={props.onDragLeave}
            onScroll={event => setScrollTop(event.currentTarget.scrollTop)}>
            <div className='forge-commit-spacer' style={{ height: props.count * props.rowHeight }}>
                {rows}
            </div>
        </div>
    );
}
