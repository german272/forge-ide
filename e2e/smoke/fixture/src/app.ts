interface User {
    readonly id: number;
    readonly name: string;
}

export function describe(user: User): string {
    return `${user.id}: ${user.name}`;
}

console.log(describe({ id: 1, name: 'Forge' }));
