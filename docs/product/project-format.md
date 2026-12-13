# Project format notes

## Render receipts

[ADR-0003](../adr/0003-store-projects-as-json-data-and-tsx-scenes.md) defines the
project layout. The render command owns the optional
`videos/<video-slug>/render-receipts/` directory and its versioned
`<export-name>.json` files. A receipt records the
fingerprints of project inputs and local imports and the SHA-256 of the
exported media.

Render publishes a new media file and a new receipt. A receipt reserves its
filename even in a checkout without the corresponding file in `out/`.
Keep receipts in version control to carry fingerprints across checkouts.
Known UTF-8 text inputs use LF for hashing, including scene sources, their
imports and project documents. Binary inputs and exported media use exact
bytes.

Projects can omit the directory. An export with an absent, malformed or
unsupported receipt needs a new render before `status` can verify it. A
checkout that has only the receipt reports the media as missing. Existing
project documents and their version require no migration.
