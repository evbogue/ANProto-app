// Profile metadata is also inherited by ordinary posts. Only an otherwise
// empty statement is presented as a profile update; signed bytes stay intact.
export function isProfileUpdate(post) {
  return !!post && !String(post.body || '').trim() &&
    !post.edit && !post.reply && !post.replyHash && !post.replyto && !post.replyTo &&
    !post.andfs && !post.blob && !post.type &&
    (['name', 'image', 'bio', 'background'].some(key => typeof post[key] === 'string') ||
      Array.isArray(post.links));
}
