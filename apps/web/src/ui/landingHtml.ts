/**
 * Neutral public landing page served at the root of the deployed site.
 * Must not contain student names, student data or links to student pages.
 */
export function renderLandingHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>AIM</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", sans-serif; background: #f5f5f4; color: #1f2326; }
  header { background: #222326; color: #f5f5f4; padding: 16px 24px; font-weight: 600; }
  main { max-width: 640px; margin: 48px auto; padding: 0 24px; line-height: 1.6; }
</style>
</head>
<body>
<header>Adaptive Individualized Mastery</header>
<main>
<p>AIM is a private learning service. There is no public content on this site.</p>
</main>
</body>
</html>
`;
}
