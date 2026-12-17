const express = require("express");

const {
  addToCart,
  fetchCartItems,
  deleteCartItem,
  updateCartItemQty,
} = require("../../controllers/shop/cart-controller");

const router = express.Router();
const { requireOwner } = require("../../helpers/security");

router.post("/add", requireOwner, addToCart);
router.get("/get/:userId", requireOwner, fetchCartItems);
router.put("/update-cart", requireOwner, updateCartItemQty);
router.delete("/:userId/:productId", requireOwner, deleteCartItem);
router.delete("/:userId/:productId/:colorId", requireOwner, deleteCartItem);

module.exports = router;
