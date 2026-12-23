# 0053. Keep the gestures that change the platform to a computer

- Status: accepted
- Date: 2026-12-21

## Context

The interface was drawn again in the design canvas of S31, with boards for a phone (a width of 390 pixels) beside
those for a computer. The phone boards show the list of databases, a database's restore window, the list of restored
databases, the choice of a minute and the confirmation of a restore. They draw nothing for protecting a database,
copying a restored database back, repointing the applications or discarding a restored database: the sheet of a
restored database sends the person to a computer. They draw no restore in manual mode, nor one without the master key
kept by Pitrus. No text decided it; the comparison of the boards with the architecture raised it as a question, and the
maintainer accepted it on 2026-12-21.

What these gestures ask for:

- Protecting installs an agent, which may ask for the master key to certify its key, reads or types the database's
  details, and, in manual mode, asks for the main password.
- Copying back and repointing stop the applications and ask for the original's name typed; discarding deletes a
  database and asks for its name typed.
- A restore in manual mode has the person apply each step on the platform's screens and paste the logs of its jobs;
  without the kept master key, the person gives the master key, a passphrase of several words or a file.

On a phone these are long gestures, with secrets typed on a small keyboard, often away from the platform's own
screens, for a destructive step; a slip there costs more than the walk to a computer.

## Decision

- **On a narrow screen (760 CSS pixels or less), the interface does not offer** protecting a database, copying back,
  repointing or discarding a restored database. Where a computer would show their button, a phone shows a line that
  says the gesture is done on a computer.
- **A restore stays possible on a phone** when the access to the platform is held (sealed or disposable key) and Pitrus
  keeps the master key: the person chooses a minute and confirms with a passkey. In manual mode, or when Pitrus does not
  keep the master key, the restore screen of a phone says the restore is done on a computer, and why.
- **The rest stays readable on a phone**: the databases, their windows and gaps, the restored databases and their
  state, the procedures under way, which can be followed.
- **The server refuses nothing by the width of a screen.** It knows no width, and a person who widens the window, or
  opens the address on a computer, finds every gesture. The rule is the interface's, and each check of a procedure
  stays the server's.

## Consequences

- The phone screens are lists and sheets (the kit's UiTapList and UiSheet), the choice of a minute a day strip and two
  wheels (UiDayStrip, UiWheel), the restore button in a bar fixed at the bottom (UiActionBar).
- A person away from a computer can still restore, the urgent gesture, while every gesture that changes or deletes the
  databases of the platform waits for a computer.
- The narrow width is read by `useNarrow` (`apps/web/src/kit/narrow.ts`), one breakpoint for the whole interface. A
  tablet held upright, above 760 pixels, gets the computer's screens.
- The end-to-end tests check the line that sends to a computer on a phone, and the gestures on a computer.

## Alternatives considered

- **Every gesture on a phone too**: the screens of protection, copy back and repoint would need a phone version each,
  with typed confirmations and secrets on a small keyboard; the risk of a wrong database typed is higher, and the
  boards did not draw them.
- **The server refusing by the device**: it cannot know the device without guessing from the user agent, which the
  person controls; a refusal it could not hold would only mislead.
