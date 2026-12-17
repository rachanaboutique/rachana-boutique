const requireAdmin = (req, res, next) => {
  if (req.user.role !== "admin") return res.status(403).json({ success: false, message: "Administrator access required" });
  next();
};
const requireOwner = (req, res, next) => {
  const ids = [req.body?.userId, req.params?.userId].filter(id => id != null);
  if (ids.some(id => typeof id !== "string" || id !== String(req.user.id)))
    return res.status(403).json({ success: false, message: "Access denied" });
  next();
};
module.exports = { requireAdmin, requireOwner };
