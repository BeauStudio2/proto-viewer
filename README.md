# Proto reference viewer

A small browser app that shows a stored Proto design in 3D and lets a signed-in person sketch a change
live: Proto rebuilds only what moves, the viewer colours it (moved blue, reshaped orange, added green), and
the budget difference appears beside it when a cited price basis is loaded. Nothing is stored by a sketch.

It is its own app. It calls Proto only through Proto's viewer API (`BeauStudio2/proto` `docs/VIEWER.md`:
`/v1/versions`, `/v1/model`, `/v1/parameters`, `/v1/sketch`) and holds no Proto, Mnemonic or Scriptor code.

## Sign-in

People sign in with their existing Signature account (Authorization Code + PKCE, public client, no secret,
no refresh token). The access token stays in page memory only. Proto asks Mnemonic who the token belongs
to and allows each call only in projects that person can read; sketching needs a role that can change.
The viewer needs its own Signature client (redirect = the viewer's exact address, audience `mnemonic-api`,
admission allowlist) and its address in Proto's `PROTO_VIEWER_ORIGINS`.

## Budget difference

The viewer multiplies and adds; it never supplies a number. It loads a price basis
(`proto-viewer-price-basis/0`) built by `tools/build_price_basis.py` from a Scriptor job model: each rate
with its citations (as-built cost record / model quantity record), and per storey the cited facade edge,
wall length and column concrete per foot. A sketch's storey height changes (from Proto's delta) times those
give the priced lines. Storeys the basis does not cover are listed as not priced, and the basis's open
gaps (for example elevators) are always shown. A price basis holds client figures: it is loaded from the
person's own disk at run time, never committed here and never baked into the image.

## Run

```sh
node --test tests/budget.test.mjs
# local: serve public/ with a config.json {protoUrl, issuer, clientId, scope, project}
docker build -t proto-viewer . && docker run -p 8080:8080 -e PROTO_URL=... -e SIGNIN_ISSUER=... -e SIGNIN_CLIENT_ID=... proto-viewer
```

Cloud Run: `gcloud run deploy proto-viewer --source . --region us-east4 --allow-unauthenticated
--set-env-vars PROTO_URL=<proto>,SIGNIN_ISSUER=<issuer>,SIGNIN_CLIENT_ID=<client>,DEFAULT_PROJECT=<name>` (optional `DEFAULT_ROOT_HASH=<root hash>`: the version a first visit loads when the project holds several, such as trade models).
The page itself is public (it is only code); every piece of data needs the person's sign-in.

three.js 0.170.0 is vendored under `public/vendor/three` (MIT, see its LICENSE).

## Wall moves

Select one wall and type a distance in "Move this ... wall in" (minus = out). The edit is Proto's
associative move: `{target: "<wall>.move", value: [dx, dy] mm, basis: "person", line: true, floors: "all"}`.
Joined walls stretch, slab edges follow, columns in the path come back as conflicts ("Select them").
The floor-height price basis does not price element moves: the budget panel lists Proto's measured
quantity changes and "Download the change for Scriptor" writes them (format `proto-sketch-quantities/0`:
edits, base version, per-element quantity changes, conflicts) for Scriptor to reprice.

## Opening a change from a link

`https://<viewer>/#project=<id>&store_ref=<ref>&change=<base64url JSON {"label": "...", "edits": [...]}>`
The fragment never reaches a server. The viewer keeps it through sign-in, loads that version and shows
the change with Apply and Ignore. Nothing is sketched until the person applies it. Each edit needs
`target`, `value` and `basis` (`person` or `rule`), as Proto takes them.
