package main

import "fmt"

// User is a smoke-test type.
type User struct {
	ID   int
	Name string
}

func describe(u User) string {
	return fmt.Sprintf("%d: %s", u.ID, u.Name)
}

func main() {
	fmt.Println(describe(User{ID: 1, Name: "Forge"}))
}
