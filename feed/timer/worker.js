// Starts the "Update the live data" workflow every hour (GitHub's own schedule can't be relied on).
// It has no address of its own: only the cron in wrangler.jsonc runs it.
// GITHUB_TOKEN is a secret: a fine-grained token for this repo only, with Actions read and write.
export default {
  async scheduled(event, env) {
    const response = await fetch(`https://api.github.com/repos/${env.REPO}/actions/workflows/${env.WORKFLOW}/dispatches`, {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${env.GITHUB_TOKEN}`,
        "User-Agent": "orbit-feed-timer",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      body: JSON.stringify({ ref: "main" }),
      signal: AbortSignal.timeout(20000),
    });
    // An error shows up as a failed run in Cloudflare's dashboard
    if (!response.ok) throw new Error(`GitHub: ${response.status} ${(await response.text()).slice(0, 200)}`);
    console.log("Started", env.WORKFLOW);
  },
};
