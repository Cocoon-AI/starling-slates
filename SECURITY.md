# Reporting a malicious slate

If a slate here does something it shouldn't (sends your files somewhere, runs
code it doesn't explain, asks for access it has no use for, or impersonates
someone), tell the curators privately. Don't open a public issue or PR about it.

**How:** use GitHub's private report (Security → Report a vulnerability), or
message a curator directly. They're listed in [CODEOWNERS](CODEOWNERS). Say which slate, which
version (a commit, or the date you installed it), and what you saw.

**What happens:** a curator pulls the slate from the catalog as soon as they
see the report. That stops new installs. Copies people already installed keep
running until they uninstall them, so we also say what the slate did, and what to
do about it, in a pinned issue here.

**If you installed it:** uninstall it in Starling's Slate Manager. That stops
its helper program, but it doesn't undo what the program already did. A slate's helper runs as you, so treat anything it could
reach as exposed.

## What being listed means

A curator read the slate before it was merged. That's a review, not a guarantee.
Listing grants a slate nothing: Starling still asks you to consent to its
access, and to approve its program, when you install it and again whenever an
update changes either.

Bugs in Starling itself go to the Starling team, not here.
