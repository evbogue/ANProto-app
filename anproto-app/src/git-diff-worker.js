import { fileDiff } from './git-file-diff.js'

self.onmessage = ({ data: { path, before, after, includePatch } }) => {
  self.postMessage(fileDiff(path, before, after, includePatch))
}
