---
name: galley-diagram
description: Use when a doc needs a diagram, or when asked to draw, add, fix or improve a flow, user flow, journey, decision tree, architecture, sequence, state diagram or data model, or to make a new icon for one, in Markdown that is read in Galley or goes to Confluence.
---

# Drawing a diagram with Galley

You write a few lines of Mermaid. Galley draws them by hand, in one pen, with its own icons, and does the layout, the
colours and the sizes. So write no colours, `style` lines, settings or positions.

## Add a diagram to a doc

1. **Pick the kind** from the table. A straight list of steps with no choice in it is a numbered list, not a diagram.
2. **Print its example** and change that, instead of starting from nothing: `galley draw --example user-flow`
3. **Put it in the doc** in this shape, where the reader needs it:

   ````markdown
   A code works for 10 minutes, and an old one leads back to the email screen.

   ```mermaid
   flowchart LR
     accTitle: How a person resets a password
     signIn[sketch:phone-screen Sign in] -->|Taps Forgot password| email[sketch:phone-screen Email]
     email -->|Taps Send| code[sketch:phone-screen Enter code]:::key
     code --> valid{Code still valid?}
     valid -->|Yes| password[sketch:phone-screen New password]
     valid -->|No| email
   ```
   ````

   The sentence above it says what to notice. `accTitle:` is the second line and says what the diagram shows.
4. **Run `galley check <file>`.** Fix every line it prints about a diagram, warnings and advice too. Each one says how.
   Run it again until it prints none.
5. **Read your arrows aloud**, one by one, against what you were told. Remove each one nobody told you about. When the
   source doesn't say where a branch goes, ask, or list it as open. The diagram and the text use the same names.

## Which kind

| The reader asks | Kind for `--example` | How to write it |
|---|---|---|
| What happens, and when does it branch? | `flow` | Boxes are steps, `{…}` is a question, `([…])` starts and ends it |
| What does the person see and tap? | `user-flow` | Boxes are screens, named like the screen. What the person does goes on the arrow |
| Who does what? | `journey` | One lane for each person, team or system |
| Which answer applies to me? | `decision-tree` | Questions with Yes and No, answers at the bottom |
| What are the parts, and what talks to what? | `architecture` | Group what belongs together. One arrow for each pair, in the direction of the request |
| In what order do the calls happen? | `sequence` | Solid arrow for a call, dashed for its answer, `alt` around success and failure |
| What states can it be in? | `state` | States are names, and what moves it on goes on the arrow |
| What do we store? | `data-model` | Three to six tables, and only the fields that matter here |

## What makes it good

- **One question for each diagram.** At most 12 boxes and 15 arrows. More than that is two diagrams: an overview and a
  detail. An architecture diagram shows the parts. Retries, answers and failures go in a sequence diagram or the text.
- **One arrow for boxes that do the same.** When the web app and the phone app both call the API, put them in a group and
  draw one arrow from the group: `clients -->|Asks for a link| api`.
- **One to four words in a box.** The detail goes in the text below. `Resize worker`, not `Worker makes three sizes`.
- **Every arrow out of a decision has a word**, just `Yes` or `No` when that is the answer, and the question is a positive
  one: `Can customers pay?` Other arrows get one to three words, or none when the boxes already say it.
- **An answer says what to do**, not only its name: `SEV2: open a channel`.
- **`:::key` on one box**, the one to notice. Highlighting two is highlighting none.
- **An icon where it helps** to tell parts apart: people, devices, outside systems. Write it in front of the label:
  `api[sketch:server API]`. `galley draw --icons` lists the names. Shapes and lines are in [assets.md](assets.md).
- **`LR` up to about five boxes in a row, `TD` for more** and for decision trees.

## Make a new icon

Only when nothing in `galley draw --icons` fits. Look for the idea, not the word: a warehouse can be `storage`.

1. Copy `example-icon.svg` from this skill's folder to `assets/icons/<name>.svg` in the docs folder. The name is one or
   two plain words, like `warehouse` or `price-tag`.
2. Draw in the same pen: 64 by 64, a margin of 5, the same two colours and line width, five to twelve strokes, and one
   small touch of yellow. Lines bow a little and corners don't quite meet. One object, no letters.
3. Run `galley check assets/icons/<name>.svg` and fix what it says until it answers "ready".
4. Use it by name, like the others: `A[sketch:warehouse Stock]`.

## Fix or change a diagram

Edit the Mermaid in the doc, never a picture of it. Keep the names in front of the brackets (`api[…]`) as they are, so the
change stays small. The reader can also change it in the app, so read the file again before you edit.

If the shell can't find `galley`, write the diagram from the shape above and tell the reader it wasn't checked.
