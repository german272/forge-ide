import { greet } from './greet.js';

var unused = 42;

export function main() {
    const name = 'Forge';
    console.log(greet(name));
}

main();
