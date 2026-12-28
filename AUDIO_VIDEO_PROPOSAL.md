# ANProto App audio and video

## Goal

Let ANProto App record, upload, sign, verify, and play audio/video attachments shared with the evbogue.com timeline. New media bytes use AndFS v1. Historical ANProto `anblob` posts remain readable but are never written by the new composer.

## Signed media contract

New media metadata belongs in the signed YAML front matter:

```yaml
type: video
andfs: <43-character URL-safe unpadded AndFS manifest hash>
mime: video/webm
media_name: clip.webm
media_size: 123456
media_url: /#<manifest-hash>
poster: /#<image-manifest-hash>
```

`poster` is optional and appears on videos when the author's browser could draw a frame.

New attachment links use ordinary `#<hash>` application routes. The router verifies the manifest and chunks, then detects the presentation type from the bytes. The body includes `media_url` as a plain link. Historical `/media/<hash>` URLs remain readable for previously signed posts. Do not put an AndFS hash in the legacy `blob` field. The signature envelope and signed YAML bytes remain the existing ANProto/APDS format.

AndFS v1 uses 256 KiB chunks, SHA-256 URL-safe unpadded hashes, and a byte-exact ordered JSON manifest. MIME and filename are signed presentation metadata outside the byte identity. The pinned AndFS implementation is in `vendor/andfs/`; do not alter its upstream files.

## Upload and playback

The browser keeps the original file in IndexedDB until delivery and signs the exact `andfs-chunks-v1` authorization JSON with the current ANProto identity. It uploads the chunks the server lacks, so interrupted uploads resume. The server verifies signature freshness, media metadata, size, manifest identity, quotas, and rate limits before writing the blocks and metadata to persistent storage. Publishing is enabled only after the upload succeeds.

New writes omit `media_source`; readers use the consuming application's configured media service. Historical absolute URLs and signed `media_source` values retain their original reader behavior. Media loads only after the reader presses play. A service worker then answers the native player's range requests, verifying each AndFS block's SHA-256 identity first. The server also exposes a verified media endpoint with GET, HEAD, and byte ranges. Where the service worker is unavailable, the browser downloads and verifies the full file, including from peers.

Existing signed posts with `blob: anblob:v1:...` keep their original reader and endpoint. The two formats have different manifests and chunk sizes and must never be relabeled or conflated.

## Limits and next checks

- Browser-native `MediaRecorder` formats are used; unsupported codecs can still fail to play on another device.
- There is no transcoding, adaptive bitrate, or live streaming.
- Cross-client checks must cover ANProto App and evbogue.com uploads, signature and byte verification, server restart recovery, reply compatibility, and audio/video seeking. Recorded validation and storage requirements live in `docs/SECOND_NODE_RECOVERY.md` and `docs/RELEASE_RECORD.md`.
- Local implementation changes do not imply production deployment; production behavior changes only after review and deployment.
