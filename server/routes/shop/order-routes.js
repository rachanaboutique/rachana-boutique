const express = require("express");

const {
  createOrder,
  getAllOrdersByUser,
  getOrderDetails,
  capturePayment,
} = require("../../controllers/shop/order-controller");

const router = express.Router();
const { requireOwner } = require("../../helpers/security");

router.post("/create", requireOwner, createOrder);
router.post("/capture", requireOwner, capturePayment);
router.get("/list/:userId", requireOwner, getAllOrdersByUser);
router.get("/details/:id", requireOwner, getOrderDetails);

module.exports = router;
