# Profile backgrounds

The signed profile may contain an optional `background` image reference in the
same content-addressed AndFS form as `image` (`/#<manifest-hash>`). The
`background_original` reference and `background_crop` transform allow the
owner to reframe it later; like the avatar original, this original is public.
Use an explicit empty `background` and `background_original`, and null
`background_crop`, to clear the cover. Older clients can ignore the new fields.
The public renderer never follows arbitrary remote URLs in these fields.

The app edits the actual profile card: cover and profile photo controls,
display name, bio and links appear in their normal positions, with one Save or
Cancel decision. The cover crop is 3:1, capped at 1280 pixels wide; avatar crops
remain square and capped at 256 pixels. Both variants use the same verified
media delivery path. A profile without a cover retains its original compact
header. Static profiles use the same cover geometry and avatar overlap.

The cover is positioned directly on the profile card: after selecting a
photo or tapping its position control, drag the cover itself or pinch to
zoom, with the avatar and name still visible. A contextual zoom slider appears
only while framing. The avatar uses a larger circular positioning view; Done
returns to the card without publishing. Use arrow keys or a mouse wheel
for keyboard and desktop positioning. Existing rotation metadata is preserved.

For either image the original (or the verified existing AndFS image when no
original is recorded) remains available. The cover is encoded only when
Save profile is pressed, and pending framing is kept with the profile draft.
One profile save publishes the changes; Cancel discards them. Reopening
restores saved scale and position instead of recropping the cropped file.
