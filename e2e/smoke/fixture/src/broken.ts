// Error Lens shows these diagnostics inline.
const count: number = 'not a number';

export function twice(value: number): number {
    return value * 2;
}

twice('3');
console.log(count);
