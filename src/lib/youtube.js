// Reconoce IDs en URLs de watch, youtu.be, embed y shorts.
export function extraerVideoId(url) {
  if (!url) return null
  const m = url.match(
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/
  )
  return m ? m[1] : null
}

export function thumbnailUrl(videoId) {
  return videoId ? `https://img.youtube.com/vi/${videoId}/hqdefault.jpg` : null
}
