<?php

declare(strict_types=1);

final class User
{
    public function __construct(public readonly int $id, public readonly string $name)
    {
    }
}

function describe(User $user): string
{
    return sprintf('%d: %s', $user->id, $user->name);
}

echo describe(new User(1, 'Forge')), PHP_EOL;
