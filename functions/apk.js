// Serves the current Android build from the site's own domain, the same way
// the main Dawaya site serves /apk.
//
// The build itself still comes from the GitHub release that CI replaces on
// every push (tag apk-latest, asset app-release.apk), but this proxy is what
// the download link uses: the file leaves Cloudflare's edge, so a pharmacist
// in Egypt never waits on GitHub, and the link stays on our own domain.
// Streaming it means the APK never has to fit inside the Pages asset limit.
const RELEASE_URL = 'https://github.com/MMO277/dawaya-pharmacy/releases/download/apk-latest/app-release.apk';

export async function onRequest(context) {
  const isHead = context.request.method === 'HEAD';
  let upstream;
  try {
    upstream = await fetch(RELEASE_URL, {
      redirect: 'follow',
      cf: { cacheEverything: true, cacheTtl: 600 },
    });
  } catch {
    return new Response('نسخة التطبيق مش متاحة دلوقتي، جرّب تاني بعد شوية.', { status: 502 });
  }
  if (!upstream.ok || !upstream.body) {
    return new Response('نسخة التطبيق مش متاحة دلوقتي، جرّب تاني بعد شوية.', { status: 502 });
  }
  const headers = new Headers({
    'Content-Type': 'application/vnd.android.package-archive',
    'Content-Disposition': 'attachment; filename="dawaya-pharmacy.apk"',
    'Cache-Control': 'public, max-age=300',
    'X-Content-Type-Options': 'nosniff',
  });
  const length = upstream.headers.get('content-length');
  if (length) headers.set('Content-Length', length);
  return new Response(isHead ? null : upstream.body, { status: 200, headers });
}
