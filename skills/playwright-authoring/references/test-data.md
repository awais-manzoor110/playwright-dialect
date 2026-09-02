# Test data

The dialect file's **Test data** row says what the project already does. Match it. The rules
below hold regardless, and the reason they matter is in the **`fullyParallel` / `workers`** row:
under parallel execution, shared mutable data is a race, not a style preference.

## The two kinds, and which to reach for

| | Static | Generated |
|---|---|---|
| What | fixed values committed with the suite | fresh values per run (faker, `randomUUID`, a timestamp) |
| Use for | boundary and invalid inputs, expected copy, reference tables | anything the test **creates** — records, names, references |
| Why | the case only means something at that exact value | two parallel workers must not collide on one record |

The failure mode of getting this backwards: a test that creates "Order ABC", passes alone, and
fails intermittently forever once a second worker creates "Order ABC" too.

## Rules

- **A test creates what it needs and owns what it created.** Read-only reference data can be
  shared; anything a test mutates should be its own, or restored afterwards.
- **Generated values still need a stable identity for locators.** Generate the name, then key
  the attribute on the id the app assigns — never on the generated string's position in a list.
- **No real customer or personal data.** Not in a fixture, not in a snapshot, not in a comment.
  Seeded synthetic data only. This is not negotiable and it is not about testing.
- **Cleanup belongs to the test that made the mess**, in `afterEach`/`afterAll`, and it must be
  tolerant of the test having failed halfway through.
- **Static data is code, not JSON**, when the project is TypeScript — a typed `as const` module
  fails at compile time when a field is renamed; a `.json` file fails at 3am in CI. Follow the
  project if it has already chosen; prefer the typed module when it hasn't.
- **Values a test asserts on live beside the test, not inside the page object.** A page object
  that hardcodes an expected total can't be reused by the test that needs a different one.

## Where it goes

Whatever the dialect file's data directory row reports. If there is none, put it next to the
fixtures the project already has and mention that you made that call.
