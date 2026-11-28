const IDENTITY_PACKAGES = Object.freeze({
  purpleShadow: {
    identity: "purpleShadow",
    version: "1.0.0",
    palette: {
      primary: "#9B75F5", secondary: "#D0B7FF", background: "#0B0812",
      surface: "#191326", text: "#F8F4FF", mutedText: "#BDB3CC",
      onPrimary: "#160D25", onSecondary: "#21152C", border: "#7A55C7",
      glow: "#9B35FF", tagline: "قوة في التفاصيل", motif: "diamond_outlined"
    }
  },
  skyJewel: {
    identity: "skyJewel",
    version: "1.0.0",
    palette: {
      primary: "#A9E8FF", secondary: "#398DFF", background: "#06111D",
      surface: "#10243B", text: "#F2FBFF", mutedText: "#B7D0DD",
      onPrimary: "#06202B", onSecondary: "#FFFFFF", border: "#58C8E8",
      glow: "#6ECFFF", tagline: "صفاء يلامس النجوم", motif: "diamond"
    }
  }
});

// These bundles contain only public visual palette metadata; serving them at
// the Vercel gateway keeps identity downloads available when an older Worker
// has not yet received the matching API route.
module.exports = async function identityPackageHandler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const identity = typeof req.query?.identity === "string" ? req.query.identity : "";
  const bundle = IDENTITY_PACKAGES[identity];
  if (!bundle) return res.status(404).json({ error: "Identity package not found" });

  return res.status(200).json(bundle);
};
