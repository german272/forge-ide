struct User {
    id: u32,
    name: String,
}

fn describe(user: &User) -> String {
    format!("{}: {}", user.id, user.name)
}

fn main() {
    let user = User { id: 1, name: String::from("Forge") };
    println!("{}", describe(&user));
}
