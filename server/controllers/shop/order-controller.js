const Razorpay = require("razorpay");
const crypto = require("crypto");
const Order = require("../../models/Order");
const Cart = require("../../models/Cart");
const Product = require("../../models/Product");
const User = require("../../models/User");
const Address = require("../../models/Address");
const sendEmail = require("../../helpers/send-email");

const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET,
});

const createOrder = async (req, res) => {
  try {
    const userId = req.user.id;
    const { cartItems: requestedItems, addressInfo, cartId } = req.body;
    if (!Array.isArray(requestedItems) || !requestedItems.length || requestedItems.length > 100)
      return res.status(400).json({ success: false, message: "Invalid cart" });
    const address = await Address.findOne({ _id: addressInfo?.addressId, userId }).lean();
    if (!address) return res.status(400).json({ success: false, message: "Invalid delivery address" });
    const sanitizedAddressInfo = { addressId: String(address._id), name: address.name, address: address.address, state: address.state, city: address.city, pincode: address.pincode, phone: address.phone, notes: address.notes };
    const cartItems = [];
    const quantities = new Map();
    for (const item of requestedItems) {
      if (!Number.isSafeInteger(item.quantity) || item.quantity < 1 || item.quantity > 100)
        return res.status(400).json({ success: false, message: "Invalid quantity" });
      const product = await Product.findById(item.productId);
      if (!product) return res.status(400).json({ success: false, message: "Product unavailable" });
      const color = item.colors?._id ? product.colors.id(item.colors._id) : null;
      if ((product.colors.length && !color) || (item.colors?._id && !color))
        return res.status(400).json({ success: false, message: "Invalid product option" });
      const key = `${product._id}:${color?._id || ""}`;
      const quantity = (quantities.get(key) || 0) + item.quantity;
      quantities.set(key, quantity);
      if (quantity > (color ? color.inventory : product.totalStock))
        return res.status(400).json({ success: false, message: "Insufficient stock" });
      const price = product.salePrice > 0 ? product.salePrice : product.price;
      if (!Number.isFinite(price) || price <= 0) return res.status(400).json({ success: false, message: "Invalid product price" });
      cartItems.push({ productId: String(product._id), title: product.title, image: product.image?.[0], price, quantity: item.quantity, productCode: product.productCode, colors: color ? { _id: String(color._id), title: color.title, image: color.image } : null });
    }
    const amount = cartItems.reduce((sum, item) => sum + Math.round(Number(item.price) * 100) * item.quantity, 0);
    if (!Number.isSafeInteger(amount) || amount <= 0) return res.status(400).json({ success: false, message: "Invalid total" });
    const totalAmount = amount / 100;

    // Create Razorpay order
    const options = {
      amount, // Razorpay expects amount in paise
      currency: "INR",
      receipt: `order_rcptid_${Date.now()}`, // Custom receipt ID
    };

    const razorpayOrder = await razorpay.orders.create(options);

    // Save the order details in the database
    const newlyCreatedOrder = new Order({
      userId,
      cartId,
      cartItems,
      addressInfo: sanitizedAddressInfo,
      orderStatus: "pending",
      paymentMethod: "razorpay",
      paymentStatus: "pending",
      totalAmount,
      orderDate: new Date(),
      orderUpdateDate: new Date(),
      razorpayOrderId: razorpayOrder.id, // Save Razorpay order ID
    });

    await newlyCreatedOrder.save();

    res.status(201).json({
      success: true,
      razorpayOrderId: razorpayOrder.id,
      amount: razorpayOrder.amount,
      currency: razorpayOrder.currency,
      orderId: newlyCreatedOrder._id,
    });
  } catch (error) {
    console.error("Error creating Razorpay order:", error);
    res.status(500).json({
      success: false,
      message: "Error while creating Razorpay order",
    });
  }
};

// Capture Razorpay Payment
const capturePayment = async (req, res) => {
  try {
    const { paymentId, orderId, signature, razorpayOrderId } = req.body;
    if (![paymentId, orderId, signature, razorpayOrderId].every(value => typeof value === "string") || !/^[a-f0-9]{64}$/i.test(signature))
      return res.status(400).json({ success: false, message: "Invalid payment details" });
    const orderRecord = await Order.findOne({ _id: orderId, userId: req.user.id, razorpayOrderId });
    if (!orderRecord) return res.status(404).json({ success: false, message: "Order not found" });
    const expected = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(`${razorpayOrderId}|${paymentId}`).digest();
    if (!crypto.timingSafeEqual(expected, Buffer.from(signature, "hex")))
      return res.status(400).json({ success: false, message: "Invalid payment signature" });
    const payment = await razorpay.payments.fetch(paymentId);
    if (payment.order_id !== razorpayOrderId || payment.amount !== Math.round(orderRecord.totalAmount * 100) || payment.currency !== "INR" || payment.status !== "captured")
      return res.status(400).json({ success: false, message: "Payment is not captured or does not match the order" });
    if (orderRecord.paymentStatus === "paid") return res.status(200).json({ success: true, message: "Payment already confirmed" });
    const session = await Order.startSession();
    let order;
    try {
      await session.withTransaction(async () => {
        order = await Order.findOne({ _id: orderId, userId: req.user.id }).session(session);
        if (order.paymentStatus === "paid") return;
        if (order.paymentStatus !== "pending") throw new Error("ORDER_NOT_PENDING");
        for (const item of order.cartItems) {
          const filter = { _id: item.productId };
          const update = { $inc: { totalStock: -item.quantity } };
          if (item.colors?._id) {
            filter.colors = { $elemMatch: { _id: item.colors._id, inventory: { $gte: item.quantity } } };
            update.$inc["colors.$.inventory"] = -item.quantity;
          } else {
            filter.totalStock = { $gte: item.quantity };
          }
          const result = await Product.updateOne(filter, update, { session });
          if (result.modifiedCount !== 1) throw new Error("INSUFFICIENT_STOCK");
        }
        order.paymentStatus = "paid";
        order.orderStatus = "confirmed";
        order.paymentId = paymentId;
        await order.save({ session });
      });
    } catch (error) {
      if (error.message === "INSUFFICIENT_STOCK") {
        await Order.updateOne({ _id: orderId, userId: req.user.id, paymentStatus: "pending" }, { $set: { paymentStatus: "stock_issue", paymentId } });
        return res.status(409).json({ success: false, message: "Payment received but stock changed. Please contact support." });
      }
      throw error;
    } finally {
      await session.endSession();
    }

    // A concurrent confirmation may have already completed this order.
    if (order.paymentId !== paymentId) return res.status(409).json({ success: false, message: "Order already paid" });
    const formatAddressForEmail = (address) => address ? address.split(',').map(part => part.trim()).join('<br>') : 'N/A';

    // Prepare immersive email message with detailed order information and an appealing UI.
    const message = `
    <div style="font-family: Arial, sans-serif; color: #2c3315; max-width: 600px; margin: 0 auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
      <div style="background-color: #fed1d6; padding: 20px; text-align: center; color: #2c3315;">
        <img src="https://res.cloudinary.com/dhkdsvdvr/image/upload/v1740216811/logo3_moey1d.png" alt="Logo" style="max-width: 150px;">
      <h2 style="margin-bottom: 5px;">Order Confirmed!</h2>
        <p style="font-size: 16px; margin-top: 0;">Thank you for your purchase.</p>
      </div>
      <div style="padding: 20px;">
        <h3 style="border-bottom: 2px solid #fed1d6; padding-bottom: 10px;">Order Details</h3>
        <p><strong>Order ID:</strong> ${order._id}</p>
        <p><strong>Total Amount:</strong> ₹${order.totalAmount}</p>
        <p><strong>Payment ID:</strong> ${order.paymentId}</p>

        ${order.cartItems && order.cartItems.length ? `
          <h4 style="margin-top: 20px; margin-bottom: 15px; color: #2c3315;">Items Ordered</h4>

          <!-- Card Layout (Mobile-First Design) -->
          <div style="display: block;">
            ${order.cartItems.map(item => `
              <table style="width: 100%; border: 1px solid #ddd; border-radius: 8px; margin-bottom: 15px; background-color: #ffffff;" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="padding: 15px; text-align: center;">
                    <img src="${item?.colors?.image || item?.image || ''}" alt="${item?.title || ''}"
                      style="width: 80px; height: 80px; object-fit: cover; border-radius: 6px; border: 1px solid #ddd; display: block; margin: 0 auto;">
                  </td>
                </tr>
                <tr>
                  <td style="padding: 0 15px 15px 15px; text-align: center;">
                    <h5 style="margin: 0 0 8px 0; font-size: 16px; font-weight: 600; color: #2c3315;">${item?.title || 'Product'}</h5>
                    ${item?.productCode ? `<p style="margin: 0 0 8px 0; font-size: 12px; color: #666;">Code: ${item.productCode}</p>` : ''}

                    <table style="width: 100%; margin-top: 10px;" cellpadding="0" cellspacing="0">
                      <tr>
                        <td style="width: 50%; text-align: center; padding: 8px; background-color: #f8f9fa; border-right: 1px solid #ddd;">
                          <strong style="font-size: 12px; color: #666;">Quantity</strong><br>
                          <span style="font-size: 14px; font-weight: 600; color: #2c3315;">${item?.quantity || 1}</span>
                        </td>
                        <td style="width: 50%; text-align: center; padding: 8px; background-color: #f8f9fa;">
                          <strong style="font-size: 12px; color: #666;">Price</strong><br>
                          <span style="font-size: 14px; font-weight: 600; color: #2c3315;">₹${item?.price || 0}</span>
                        </td>
                      </tr>
                    </table>

                    ${item?.colors?.title ? `
                      <div style="margin-top: 12px; padding: 10px; background-color: #fed1d6; border-radius: 6px; border: 1px solid #f8b2c1;">
                        <div style="display: flex; align-items: center; justify-content: center; gap: 8px;">
                          <strong style="font-size: 13px; color: #2c3315;">Color:</strong>
                          <span style="font-size: 13px; color: #2c3315; font-weight: 600;">${item.colors.title}</span>
                        </div>
                      </div>
                    ` : ''}
                  </td>
                </tr>
              </table>
            `).join('')}
          </div>


        ` : ''}

        <div style="margin-top: 20px; padding: 15px; background-color: #f8f9fa; border-radius: 6px; border-left: 4px solid #2c3315;">
          <h4 style="margin: 0 0 15px 0; color: #2c3315; font-size: 16px;">📍 Shipping Address</h4>
          <div style="background-color: white; padding: 12px; border-radius: 4px; line-height: 1.6;">
            <p style="margin: 0 0 8px 0; font-weight: 600; color: #2c3315;">${order.addressInfo?.name || order.user?.userName || 'Customer'}</p>
            <p style="margin: 0 0 4px 0; color: #333;">${formatAddressForEmail(order.addressInfo?.address)}</p>
            ${order.addressInfo?.state ? `<p style="margin: 0 0 4px 0; color: #333;">${order.addressInfo.state}</p>` : ''}
            <p style="margin: 0 0 4px 0; color: #333;">${order.addressInfo?.city || 'N/A'} - ${order.addressInfo?.pincode || 'N/A'}</p>
            <p style="margin: 0 0 8px 0; color: #333;"><strong>Phone:</strong> ${order.addressInfo?.phone || 'N/A'}</p>
            ${order.addressInfo?.notes ? `<p style="margin: 8px 0 0 0; padding: 8px; background-color: #f8f9fa; border-radius: 3px; font-style: italic; color: #666; font-size: 14px;"><strong>Landmark:</strong> ${order.addressInfo.notes}</p>` : ''}
          </div>
        </div>

        <div style="text-align: center; margin-top: 30px;">
          <a href="${process.env.FRONTEND_URL}/shop/account" style="display: inline-block; background-color: #fed1d6; color: #2c3315; padding: 14px 28px; font-size: 16px; text-decoration: none; border-radius: 4px; font-weight: bold;"> View Your Order</a>
        </div>
      </div>
      <div style="background-color: #f7f7f7; padding: 12px; text-align: center; font-size: 12px; color: #777;">
        <p>If you have any questions, please contact our support team.</p>
      </div>
    </div>
  `;





    // Determine the recipient email using order.email or fallback to the user's profile.
    const recipientEmail = order.email || (await User.findById(order.userId)).email;

    // Send confirmation email to customer
    await sendEmail({
      email: recipientEmail,
      subject: "Order Confirmation - Your Order is Confirmed",
      message,
    });

    // Send notification email to admin (Updated: Mobile-only layout)
    const adminEmail = "rachanaboutiquechennai@gmail.com";
    const adminMessage = `
    <div style="font-family: Arial, sans-serif; color: #2c3315; max-width: 600px; margin: 0 auto; border: 1px solid #ddd; border-radius: 8px; overflow: hidden;">
      <div style="background-color: #fed1d6; padding: 20px; text-align: center; color: #2c3315;">
        <img src="https://res.cloudinary.com/dhkdsvdvr/image/upload/v1740216811/logo3_moey1d.png" alt="Logo" style="max-width: 150px;">
        <h2 style="margin-bottom: 5px;">New Order Received!</h2>
        <p style="font-size: 16px; margin-top: 0;">A new order has been placed and payment confirmed.</p>
      </div>
      <div style="padding: 20px;">
        <h3 style="border-bottom: 2px solid #fed1d6; padding-bottom: 10px;">Order Details</h3>
        <p><strong>Order ID:</strong> ${order._id}</p>
        <p><strong>Customer Email:</strong> ${recipientEmail}</p>
        <p><strong>Total Amount:</strong> ₹${order.totalAmount}</p>
        <p><strong>Payment Status:</strong> Paid</p>
        <p><strong>Order Date:</strong> ${new Date(order.orderDate).toLocaleDateString("en-GB")}</p>

        ${order.cartItems && order.cartItems.length > 0 ? `
          <div style="margin-top: 20px;">
            <h4 style="margin-bottom: 15px; color: #2c3315;">Items Ordered:</h4>

            <!-- Card Layout (Mobile-First Design) -->
            <div style="display: block;">
              ${order.cartItems.map(item => `
                <table style="width: 100%; border: 1px solid #ddd; border-radius: 8px; margin-bottom: 15px; background-color: #ffffff;" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="padding: 15px; text-align: center;">
                      <img src="${item?.colors?.image || item?.image || ''}" alt="${item?.title || ''}"
                        style="width: 80px; height: 80px; object-fit: cover; border-radius: 6px; border: 1px solid #ddd; display: block; margin: 0 auto;">
                    </td>
                  </tr>
                  <tr>
                    <td style="padding: 0 15px 15px 15px; text-align: center;">
                      <h5 style="margin: 0 0 8px 0; font-size: 16px; font-weight: 600; color: #2c3315;">${item?.title || 'Product'}</h5>
                      ${item?.productCode ? `<p style="margin: 0 0 8px 0; font-size: 12px; color: #666;">Code: ${item.productCode}</p>` : ''}

                      <table style="width: 100%; margin-top: 10px;" cellpadding="0" cellspacing="0">
                        <tr>
                          <td style="width: 50%; text-align: center; padding: 8px; background-color: #f8f9fa; border-right: 1px solid #ddd;">
                            <strong style="font-size: 12px; color: #666;">Quantity</strong><br>
                            <span style="font-size: 14px; font-weight: 600; color: #2c3315;">${item?.quantity || 1}</span>
                          </td>
                          <td style="width: 50%; text-align: center; padding: 8px; background-color: #f8f9fa;">
                            <strong style="font-size: 12px; color: #666;">Price</strong><br>
                            <span style="font-size: 14px; font-weight: 600; color: #2c3315;">₹${item?.price || 0}</span>
                          </td>
                        </tr>
                      </table>

                      ${item?.colors?.title ? `
                        <div style="margin-top: 12px; padding: 10px; background-color: #fed1d6; border-radius: 6px; border: 1px solid #f8b2c1;">
                          <div style="display: flex; align-items: center; justify-content: center; gap: 8px;">
                            <strong style="font-size: 13px; color: #2c3315;">Color:</strong>
                            <span style="font-size: 13px; color: #2c3315; font-weight: 600;">${item.colors.title}</span>
                          </div>
                        </div>
                      ` : ''}
                    </td>
                  </tr>
                </table>
              `).join('')}
            </div>


          </div>
        ` : ''}

        <div style="margin-top: 20px; padding: 15px; background-color: #fff3cd; border-radius: 6px; border-left: 4px solid #ffc107;">
          <h4 style="margin: 0 0 15px 0; color: #856404; font-size: 16px;">👤 Customer & Shipping Information</h4>
          <div style="background-color: white; padding: 12px; border-radius: 4px;">
            <div style="margin-bottom: 15px;">
              <p style="margin: 0 0 4px 0; font-weight: 600; color: #2c3315; font-size: 15px;">${order.addressInfo?.name || order.user?.userName || 'Customer'}</p>
              <p style="margin: 0; color: #666; font-size: 14px;">${order.user?.email || recipientEmail || 'N/A'}</p>
            </div>
            <div style="border-top: 1px solid #eee; padding-top: 12px;">
              <p style="margin: 0 0 8px 0; font-weight: 600; color: #2c3315;">📍 Delivery Address:</p>
              <div style="margin-left: 15px; line-height: 1.5;">
                ${order.addressInfo?.name ? `<p style="margin: 0 0 4px 0; color: #333; font-weight: 600;"><strong>👤 Name:</strong> ${order.addressInfo.name}</p>` : ''}
                <p style="margin: 0 0 4px 0; color: #333;">${formatAddressForEmail(order.addressInfo?.address)}</p>
                ${order.addressInfo?.state ? `<p style="margin: 0 0 4px 0; color: #333;">${order.addressInfo.state}</p>` : ''}
                <p style="margin: 0 0 4px 0; color: #333;">${order.addressInfo?.city || 'N/A'} - ${order.addressInfo?.pincode || 'N/A'}</p>
                <p style="margin: 0 0 8px 0; color: #333;"><strong>📞 Phone:</strong> ${order.addressInfo?.phone || 'N/A'}</p>
                ${order.addressInfo?.notes ? `<p style="margin: 8px 0 0 0; padding: 8px; background-color: #f8f9fa; border-radius: 3px; font-style: italic; color: #666; font-size: 13px;"><strong>� Landmark:</strong> ${order.addressInfo.notes}</p>` : ''}
              </div>
            </div>
          </div>
        </div>
      </div>
      <div style="background-color: #f7f7f7; padding: 12px; text-align: center; font-size: 12px; color: #777;">
        <p>Please process this order for fulfillment.</p>
      </div>
    </div>
    `;

    await sendEmail({
      email: adminEmail,
      subject: `New Order #${order._id.toString().slice(-8)} - ₹${order.totalAmount}`,
      message: adminMessage,
    });

    res.status(200).json({
      success: true,
      message: "Payment captured and immersive confirmation email sent successfully",
    });
  } catch (error) {
    console.error("Error capturing Razorpay payment:", error);
    res.status(500).json({
      success: false,
      message: "Payment capture failed",
    });
  }
};



const getAllOrdersByUser = async (req, res) => {
  try {
    const { userId } = req.params;

    const orders = await Order.find({ userId });

    if (!orders.length) {
      return res.status(404).json({
        success: false,
        message: "No orders found!",
      });
    }

    res.status(200).json({
      success: true,
      data: orders,
    });
  } catch (e) {
    console.log(e);
    res.status(500).json({
      success: false,
      message: "Some error occured!",
    });
  }
};

const getOrderDetails = async (req, res) => {
  try {
    const { id } = req.params;

    const order = await Order.findOne({ _id: id, userId: req.user.id });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: "Order not found!",
      });
    }

    res.status(200).json({
      success: true,
      data: order,
    });
  } catch (e) {
    console.log(e);
    res.status(500).json({
      success: false,
      message: "Some error occured!",
    });
  }
};

module.exports = {
  createOrder,
  capturePayment,
  getAllOrdersByUser,
  getOrderDetails,
};
