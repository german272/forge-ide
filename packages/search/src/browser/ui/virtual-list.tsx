import * as React from '@theia/core/shared/react';

export interface VirtualListProps {
    readonly count: number;
    readonly rowHeight: number;
    readonly renderRow: (index: number) => React.ReactNode;
    /** Keeps this row in view whenever it changes. */
    readonly scrollToIndex?: number;
    readonly className?: string;
    readonly tabIndex?: number;
    readonly onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
    readonly ariaLabel?: string;
}

const OVERSCAN = 8;

/** Fixed-height virtualized list: only the visible rows (plus a few) are in the DOM. */
export function VirtualList(props: VirtualListProps): React.ReactElement {
    const container = React.useRef<HTMLDivElement>(null);
    const [scrollTop, setScrollTop] = React.useState(0);
    const [height, setHeight] = React.useState(0);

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
        const index = props.scrollToIndex;
        if (!node || index === undefined || index < 0) {
            return;
        }
        const top = index * props.rowHeight;
        const viewHeight = node.clientHeight;
        if (top < node.scrollTop) {
            node.scrollTop = top;
        } else if (top + props.rowHeight > node.scrollTop + viewHeight) {
            node.scrollTop = top + props.rowHeight - viewHeight;
        }
    }, [props.scrollToIndex, props.rowHeight]);

    React.useLayoutEffect(() => {
        // The list shrank below the scroll position (new search): start from the top.
        const node = container.current;
        if (node && node.scrollTop > props.count * props.rowHeight) {
            node.scrollTop = 0;
            setScrollTop(0);
        }
    }, [props.count, props.rowHeight]);

    const first = Math.max(0, Math.floor(scrollTop / props.rowHeight) - OVERSCAN);
    const visible = Math.ceil((height || 600) / props.rowHeight) + OVERSCAN * 2;
    const last = Math.min(props.count, first + visible);
    const rows: React.ReactNode[] = [];
    for (let index = first; index < last; index++) {
        rows.push(
            <div key={index} className='forge-virtual-row' style={{ transform: `translateY(${index * props.rowHeight}px)`, height: props.rowHeight }}>
                {props.renderRow(index)}
            </div>
        );
    }
    return (
        <div
            ref={container}
            className={`forge-virtual-list ${props.className ?? ''}`}
            tabIndex={props.tabIndex}
            onKeyDown={props.onKeyDown}
            role='listbox'
            aria-label={props.ariaLabel}
            onScroll={event => setScrollTop(event.currentTarget.scrollTop)}>
            <div className='forge-virtual-spacer' style={{ height: props.count * props.rowHeight }}>
                {rows}
            </div>
        </div>
    );
}

/** Row height from the theme token (24px, 20px in compact mode). */
export function themeRowHeight(): number {
    const value = parseFloat(getComputedStyle(document.body).getPropertyValue('--forge-row-height'));
    return Number.isFinite(value) && value > 0 ? value : 24;
}

/** Line text with the match highlighted. */
export function HighlightedText(props: { readonly text: string; readonly start: number; readonly end: number }): React.ReactElement {
    const { text, start, end } = props;
    if (end <= start || start >= text.length) {
        return <span className='forge-find-line-text'>{text}</span>;
    }
    return (
        <span className='forge-find-line-text'>
            {text.substring(0, start)}
            <mark className='forge-find-highlight'>{text.substring(start, end)}</mark>
            {text.substring(end)}
        </span>
    );
}
