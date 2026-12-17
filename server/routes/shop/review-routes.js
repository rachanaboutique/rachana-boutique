const express = require("express");

const {
  addProductReview,
  getProductReviews,
} = require("../../controllers/shop/product-review-controller");

const router = express.Router();

const { authMiddleware } = require("../../controllers/auth/auth-controller");
router.post("/add", authMiddleware, (req, res, next) => { req.body.userId = req.user.id; req.body.userName = req.user.userName; next(); }, addProductReview);
router.get("/:productId", getProductReviews);

module.exports = router;
