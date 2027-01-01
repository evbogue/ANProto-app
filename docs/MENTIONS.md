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
