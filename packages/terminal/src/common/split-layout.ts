import type { SplitNode, SplitOrientation } from './terminal-types.js';

/**
 * Pure helpers over the split tree of a terminal tab (no Theia imports). A path is the list of
 * child indexes from the root to a node: `[]` is the root, `[1, 0]` the first child of the second
 * child. Every function returns a new tree and never mutates its input.
 */

export type SplitPath = readonly number[];

export type SplitBranch = Extract<SplitNode, { kind: 'split' }>;

export function leaf(sessionId: string): SplitNode {
    return { kind: 'leaf', sessionId };
}

/** Session ids of the leaves, in visual order (left to right, top to bottom). */
export function leafIds(root: SplitNode): string[] {
    if (root.kind === 'leaf') {
        return [root.sessionId];
    }
    return root.children.flatMap(leafIds);
}

export function nodeAt(root: SplitNode, path: SplitPath): SplitNode | undefined {
    let node: SplitNode | undefined = root;
    for (const index of path) {
        if (!node || node.kind !== 'split') {
            return undefined;
        }
        node = node.children[index];
    }
    return node;
}

/** Path of the leaf of a session, or undefined if the session is not in the tree. */
export function findLeafPath(root: SplitNode, sessionId: string): number[] | undefined {
    if (root.kind === 'leaf') {
        return root.sessionId === sessionId ? [] : undefined;
    }
    for (let index = 0; index < root.children.length; index++) {
        const path = findLeafPath(root.children[index], sessionId);
        if (path) {
            return [index, ...path];
        }
    }
    return undefined;
}

/**
 * Sizes as fractions of 1, one per child. Missing, non-finite or non-positive entries fall back to
 * equal sizes; otherwise the sizes are scaled to sum to 1.
 */
export function normalizeSizes(sizes: readonly number[] | undefined, count: number): number[] {
    if (count <= 0) {
        return [];
    }
    const equal = Array.from({ length: count }, () => 1 / count);
    if (!sizes || sizes.length !== count || sizes.some(size => !Number.isFinite(size) || size <= 0)) {
        return equal;
    }
    const total = sizes.reduce((sum, size) => sum + size, 0);
    return sizes.map(size => size / total);
}

function split(orientation: SplitOrientation, children: readonly SplitNode[], sizes?: readonly number[]): SplitBranch {
    return { kind: 'split', orientation, children, sizes: normalizeSizes(sizes, children.length) };
}

function replaceAt(root: SplitNode, path: SplitPath, replacement: SplitNode): SplitNode {
    if (path.length === 0) {
        return replacement;
    }
    if (root.kind !== 'split') {
        return root;
    }
    const [index, ...rest] = path;
    const children = root.children.map((child, childIndex) => childIndex === index ? replaceAt(child, rest, replacement) : child);
    return { ...root, children };
}

/**
 * Puts a new session next to an existing one. `horizontal` = to the right, `vertical` = below
 * (`before: true` = left / above). If the target already sits in a split of the same orientation,
 * the new pane joins that split and takes half of the target's size; otherwise the target leaf
 * becomes a two-pane split. Returns the tree unchanged if the target is not found.
 */
export function insertSplit(root: SplitNode, targetSessionId: string, newSessionId: string, orientation: SplitOrientation, before = false): SplitNode {
    const path = findLeafPath(root, targetSessionId);
    if (!path) {
        return root;
    }
    const added = leaf(newSessionId);
    if (path.length > 0) {
        const parentPath = path.slice(0, -1);
        const parent = nodeAt(root, parentPath);
        if (parent && parent.kind === 'split' && parent.orientation === orientation) {
            const index = path[path.length - 1];
            const sizes = normalizeSizes(parent.sizes, parent.children.length);
            const half = sizes[index] / 2;
            const children = [...parent.children];
            const nextSizes = [...sizes];
            const insertAt = before ? index : index + 1;
            nextSizes[index] = half;
            children.splice(insertAt, 0, added);
            nextSizes.splice(insertAt, 0, half);
            return replaceAt(root, parentPath, split(orientation, children, nextSizes));
        }
    }
    const target = leaf(targetSessionId);
    return replaceAt(root, path, split(orientation, before ? [added, target] : [target, added], [0.5, 0.5]));
}

/**
 * Removes the leaf of a session. Splits left with one child collapse into that child, and a split
 * nested in a split of the same orientation is merged into it. The removed pane's size goes to the
 * remaining siblings proportionally. Returns undefined when the last leaf is removed, and the tree
 * unchanged when the session is not found.
 */
export function removeLeaf(root: SplitNode, sessionId: string): SplitNode | undefined {
    if (root.kind === 'leaf') {
        return root.sessionId === sessionId ? undefined : root;
    }
    if (!findLeafPath(root, sessionId)) {
        return root;
    }
    const sizes = normalizeSizes(root.sizes, root.children.length);
    const children: SplitNode[] = [];
    const nextSizes: number[] = [];
    root.children.forEach((child, index) => {
        const next = removeLeaf(child, sessionId);
        if (next) {
            children.push(next);
            nextSizes.push(sizes[index]);
        }
    });
    return normalizeLayout(children.length === 0 ? undefined : split(root.orientation, children, nextSizes));
}

/**
 * Canonical form: no empty or single-child splits, no split directly inside a split of the same
 * orientation (its children are spliced into the parent, scaled by its size), sizes normalized.
 */
export function normalizeLayout(root: SplitNode | undefined): SplitNode | undefined {
    if (!root || root.kind === 'leaf') {
        return root;
    }
    const sizes = normalizeSizes(root.sizes, root.children.length);
    const children: SplitNode[] = [];
    const nextSizes: number[] = [];
    root.children.forEach((child, index) => {
        const normalized = normalizeLayout(child);
        if (!normalized) {
            return;
        }
        if (normalized.kind === 'split' && normalized.orientation === root.orientation) {
            const childSizes = normalizeSizes(normalized.sizes, normalized.children.length);
            normalized.children.forEach((grandChild, grandIndex) => {
                children.push(grandChild);
                nextSizes.push(sizes[index] * childSizes[grandIndex]);
            });
        } else {
            children.push(normalized);
            nextSizes.push(sizes[index]);
        }
    });
    if (children.length === 0) {
        return undefined;
    }
    if (children.length === 1) {
        return children[0];
    }
    return split(root.orientation, children, nextSizes);
}

/** New sizes for the split at `path` (normalized); the tree is unchanged if `path` is not a split. */
export function setSizesAt(root: SplitNode, path: SplitPath, sizes: readonly number[]): SplitNode {
    const node = nodeAt(root, path);
    if (!node || node.kind !== 'split') {
        return root;
    }
    return replaceAt(root, path, { ...node, sizes: normalizeSizes(sizes, node.children.length) });
}

/** Shape of the tree without sizes: equal keys = the same widgets can be reused, only sizes differ. */
export function structureKey(root: SplitNode): string {
    if (root.kind === 'leaf') {
        return root.sessionId;
    }
    return `${root.orientation === 'horizontal' ? 'H' : 'V'}(${root.children.map(structureKey).join(',')})`;
}

/**
 * The pane to focus after a session's pane closes: the previous sibling's nearest leaf, else the
 * next one. Undefined if the session is the only leaf or not in the tree.
 */
export function neighborLeaf(root: SplitNode, sessionId: string): string | undefined {
    const ids = leafIds(root);
    const index = ids.indexOf(sessionId);
    if (index < 0 || ids.length < 2) {
        return undefined;
    }
    return index > 0 ? ids[index - 1] : ids[index + 1];
}
