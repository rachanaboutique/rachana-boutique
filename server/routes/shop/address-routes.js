const express = require("express");

const {
  addAddress,
  fetchAllAddress,
  editAddress,
  deleteAddress,
} = require("../../controllers/shop/address-controller");

const router = express.Router();
const { requireOwner } = require("../../helpers/security");

router.post("/add", requireOwner, addAddress);
router.get("/get/:userId", requireOwner, fetchAllAddress);
router.delete("/delete/:userId/:addressId", requireOwner, deleteAddress);
router.put("/update/:userId/:addressId", requireOwner, editAddress);

module.exports = router;
