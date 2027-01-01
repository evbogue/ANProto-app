# Public @ mentions

Type `@` and part of a profile name (or paste a public key) in a public post,
reply, quote, or edit composer. Pick from the matching profiles by touch, click,
or arrow keys and Enter. The full-screen writing composer uses the same picker.

Mentions are ordinary Markdown profile links in the signed body, for example:

```markdown
[@Display name](#author/BASE64_PUBLIC_KEY_PERCENT_ENCODED)
```

The key is authoritative, not a unique username or mutable display name. The
shared reader recognizes only actual Markdown links whose label starts with
`@` and whose destination is a valid `#author/` key, not raw text or code.
Signed-out rendering maps that link to the corresponding public profile.
Recipients see one unread Activity entry per post, even if named more than once;
a reply or quote already in Activity is not duplicated. The current authorized
revision controls whether a mention is present. Muted, blocked and hidden posts
are excluded. Activity read and archive behavior is unchanged.

Selecting a mention does not publish anything, grant writer access, add someone
to a private conversation, or send a DM. Mentions use the existing public
record sync. Browser push subscription preferences remain unchanged; mentions
are delivered to the named recipient's in-app Activity feed.

## Profile previews

The signed text remains an inline link, without an inline photo. Hover with a
mouse, or tap/click/activate it with Enter, to see the current signed profile
name, photo, short public key and bio. The name and avatar link to the profile;
the Follow control uses the existing follow workflow. Escape, an outside tap
or navigation closes the card. A modified click or a JavaScript-free public
page still opens the exact profile directly.

Preview details come from the already verified profile index, not the
display label embedded by the post's author. Photos load on demand and reuse
the cached avatar pipeline in the app (the public site uses its own media
routes). Unknown profiles fall back to the public key. The app respects
blocked profiles, and private/quiet bodies do not instantiate previews.
