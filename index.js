const express = require("express");
const cors = require("cors");
const { MongoClient, ObjectId } = require("mongodb");
require("dotenv").config();

const Stripe = require("stripe");
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

const app = express();
const port = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

const client = new MongoClient(process.env.MONGO_URI);

const { createRemoteJWKSet, jwtVerify } = require("jose-cjs");

const JWKS = createRemoteJWKSet(
  new URL(
    process.env.BETTER_AUTH_URL
      ? `${process.env.BETTER_AUTH_URL}/api/auth/jwks`
      : "process.env.BETTER_AUTH_URL/api/auth/jwks"
  )
);

// ==========================================
// MIDDLEWARES & HELPERS
// ==========================================

const verifyToken = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return res.status(401).json({
        success: false,
        message: "Unauthorized access! No token provided.",
      });
    }

    const token = authHeader.split(" ")[1];
    const { payload } = await jwtVerify(token, JWKS);

    req.user = payload;
    next();
  } catch (error) {
    console.error("Token verification error:", error.message);

    return res.status(403).json({
      success: false,
      message: "Forbidden! Invalid or expired token.",
    });
  }
};

const getAuthenticatedUserId = (req) => {
  return req.user?.sub || null;
};

const isValidUserId = (id) => {
  return typeof id === "string" && ObjectId.isValid(id);
};

// ==========================================
// DATABASE COLLECTIONS (Top-level for Vercel)
// ==========================================

const db = client.db("arthub");
const artworksCollection = db.collection("artworks");
const ordersCollection = db.collection("seles");
const usersCollection = db.collection("user");
const reviewsCollection = db.collection("reviews");

// ADMIN AUTHENTICATION MIDDLEWARE
const verifyAdmin = async (req, res, next) => {
  try {
    const email = req.user?.email;
    const tokenUserId = req.user?.sub || req.user?.id;

    let adminUser = null;

    if (email) {
      adminUser = await usersCollection.findOne({ email });
    }

    if (!adminUser && tokenUserId && ObjectId.isValid(tokenUserId)) {
      adminUser = await usersCollection.findOne({
        _id: new ObjectId(tokenUserId),
      });
    }

    if (!adminUser) {
      return res.status(401).json({
        success: false,
        message: "User account not found",
      });
    }

    if (adminUser.role !== "admin") {
      return res.status(403).json({
        success: false,
        message: "Access denied! Admin permission required.",
      });
    }

    req.admin = adminUser;
    next();
  } catch (error) {
    console.error("Admin verification error:", error);

    return res.status(500).json({
      success: false,
      message: "Admin verification failed",
    });
  }
};

// ==========================================
// PUBLIC ROUTES (No Token Required)
// ==========================================

app.get("/", (req, res) => {
  res.send("Server is running and connected to DB!");
});

app.get("/api/home-data", async (req, res) => {
  try {
    const artworks = await artworksCollection
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    const artists = await usersCollection
      .find({ role: "artist" })
      .project({ password: 0, hashedPassword: 0 })
      .toArray();

    const reviews = await reviewsCollection
      .find({})
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      artworks,
      artists,
      reviews,
      data: artworks,
    });
  } catch (error) {
    console.error("Get Home Data Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch home data",
    });
  }
});

// সব আর্টওয়ার্ক দেখানোর জন্য (সার্চ ও ক্যাটাগরি ফিল্টারসহ)
app.get("/api/all/artworks", async (req, res) => {
  try {
    const { category, search } = req.query;
    let query = {};

    if (category && category !== "All") {
      query.category = category;
    }

    if (search) {
      query.title = { $regex: search, $options: "i" };
    }

    const result = await artworksCollection
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    res.status(200).json({
      success: true,
      data: result,
    });
  } catch (error) {
    console.error("Get All Artworks Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to fetch artworks",
    });
  }
});

// টপ আর্টিস্টদের দেখানোর জন্য
// app.get("/api/top-buyers", async (req, res) => {
//   try {
//     // ১. সফল কেনাকাটাগুলোর ওপর ভিত্তি করে গ্রুপ ও কাউন্ট করা
//     const topBuyersAggregate = await ordersCollection.aggregate([
//       {
//         $match: {
//           status: "paid",
//           type: "purchase" // শুধু আর্টওয়ার্ক কেনার হিসাব ধরার জন্য
//         }
//       },
//       {
//         $group: {
//           _id: "$userId",
//           totalBought: { $sum: 1 },
//           totalSpent: { $sum: "$price" }
//         }
//       },
//       {
//         $sort: { totalBought: -1, totalSpent: -1 }
//       },
//       {
//         $limit: 3 // শুধু শীর্ষ ৩ জন
//       }
//     ]).toArray();

//     // ২. ইউজারদের প্রোফাইল তথ্য (নাম, ছবি ইত্যাদি) যুক্ত করা
//     const topBuyers = await Promise.all(
//       topBuyersAggregate.map(async (item) => {
//         let buyerId = item._id;
//         let user = null;

//         if (ObjectId.isValid(buyerId)) {
//           user = await usersCollection.findOne({ _id: new ObjectId(buyerId) });
//         }

//         return {
//           userId: buyerId,
//           name: user?.name || "Anonymous Buyer",
//           avatar:
//             user?.image ||
//             user?.avatar ||
//             `https://ui-avatars.com/api/?name=${encodeURIComponent(user?.name || "Buyer")}&background=7c3aed&color=fff`,
//           totalBought: item.totalBought,
//           totalSpent: item.totalSpent || 0
//         };
//       })
//     );

//     res.status(200).json({
//       success: true,
//       data: topBuyers,
//     });
//   } catch (error) {
//     console.error("Get Top Buyers Error:", error);
//     res.status(500).json({
//       success: false,
//       message: "Failed to fetch top buyers",
//     });
//   }
// });

  app.get("/api/top-artists", verifyToken, async (req, res) => {
      try {
        const topArtistsData = await ordersCollection
          .aggregate([
            {
              $group: {
                _id: "$artistId",
                totalSales: { $sum: 1 },
                totalRevenue: { $sum: "$price" },
              },
            },
            { $sort: { totalSales: -1 } },
            { $limit: 3 },
          ])
          .toArray();
        const artistIds = topArtistsData.map((item) => new ObjectId(item._id));
        const artistsInfo = await usersCollection
          .find({ _id: { $in: artistIds } })
          .toArray();
        const result = topArtistsData.map((stat) => {
          const artist = artistsInfo.find((u) => u._id.toString() === stat._id);
          return {
            artistId: stat._id,
            name: artist?.name || artist?.username || "Featured Artist",
            avatar:
              artist?.image ||
              artist?.photoURL ||
              "https://i.ibb.co/5G02kwv/default-avatar.png",
            totalSales: stat.totalSales,
            totalRevenue: stat.totalRevenue,
          };
        });

        res.send({ success: true, data: result });
      } catch (error) {
        console.error("Top Artists Error:", error);
        res
          .status(500)
          .send({ success: false, message: "Failed to fetch top artists" });
      }
    });

    



// ==========================================
// ARTWORK ROUTES (Protected)
// ==========================================

app.get("/api/artworks", verifyToken, async (req, res) => {
  try {
    const { artistId } = req.query;

    if (!artistId) {
      return res.status(400).send({
        success: false,
        message: "Artist ID is required",
      });
    }

    const result = await artworksCollection
      .find({ artistId })
      .sort({ createdAt: -1 })
      .toArray();

    res.send({
      success: true,
      data: result,
    });
  } catch (error) {
    console.error("Get Artworks Error:", error);
    res.status(500).send({
      success: false,
      message: "Failed to fetch artworks",
    });
  }
});

app.post("/api/artworks", verifyToken, async (req, res) => {
  try {
    const artworkData = req.body;

    const result = await artworksCollection.insertOne({
      ...artworkData,
      createdAt: new Date(),
    });

    res.status(201).json({
      success: true,
      message: "Artwork added successfully",
      result,
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: error.message,
    });
  }
});

app.get("/api/artworks/:id", verifyToken, async (req, res) => {
  try {
    const id = req.params.id;
    const query = { _id: new ObjectId(id) };
    const result = await artworksCollection.findOne(query);

    if (!result) {
      return res
        .status(404)
        .send({ success: false, message: "Artwork not found" });
    }

    res.send({ success: true, data: result });
  } catch (error) {
    console.error("Get Single Artwork Error:", error);
    res
      .status(500)
      .send({ success: false, message: "Failed to fetch artwork" });
  }
});

app.patch("/api/artworks/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const updatedData = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        success: false,
        message: "Invalid Artwork ID",
      });
    }

    const filter = { _id: new ObjectId(id) };

    const updateDoc = {
      $set: {
        title: updatedData.title,
        category: updatedData.category,
        description: updatedData.description,
        price: Number(updatedData.price),
        stock: Number(updatedData.stock),
        ...(updatedData.image && { image: updatedData.image }),
        updatedAt: new Date(),
      },
    };

    const result = await artworksCollection.updateOne(filter, updateDoc);

    if (result.matchedCount === 0) {
      return res.status(404).send({
        success: false,
        message: "Artwork not found",
      });
    }

    res.status(200).send({
      success: true,
      message: "Artwork updated successfully",
      data: result,
    });
  } catch (error) {
    console.error("Update Artwork Error:", error);
    res.status(500).send({
      success: false,
      message: error.message,
    });
  }
});

app.delete("/api/artworks/:id", verifyToken, async (req, res) => {
  try {
    const id = req.params.id;

    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .send({ success: false, message: "Invalid artwork ID format" });
    }

    const query = { _id: new ObjectId(id) };
    const artwork = await artworksCollection.findOne(query);

    if (!artwork) {
      return res
        .status(404)
        .send({ success: false, message: "Artwork not found" });
    }

    const result = await artworksCollection.deleteOne(query);

    res.send({
      success: true,
      message: "Artwork deleted successfully",
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    console.error("Delete Artwork Error:", error);
    res
      .status(500)
      .send({ success: false, message: "Failed to delete artwork" });
  }
});

// ==========================================
// SALES & ORDERS ROUTES
// ==========================================

app.get("/api/sales", async (req, res) => {
  try {
    const artistId = req.query.artistId;

    if (!artistId) {
      return res
        .status(400)
        .send({ success: false, message: "Artist ID is required" });
    }

    const sales = await ordersCollection
      .find({ artistId: artistId })
      .toArray();

    res.send({ success: true, data: sales });
  } catch (error) {
    console.error("Sales History Error:", error);
    res
      .status(500)
      .send({ success: false, message: "Failed to fetch sales history" });
  }
});

app.get("/api/orders", verifyToken, async (req, res) => {
  try {
    const userId = req.query.userId;
    if (!userId) {
      return res
        .status(400)
        .send({ success: false, message: "User ID is required" });
    }

    const orders = await ordersCollection
      .find({ userId: userId })
      .sort({ createdAt: -1 })
      .toArray();

    res.send({ success: true, data: orders });
  } catch (error) {
    console.error("Fetch Orders Error:", error);
    res.status(500).send({
      success: false,
      message: "Failed to fetch purchase history",
    });
  }
});

app.get("/api/user/bought-artworks", verifyToken, async (req, res) => {
  try {
    const userId = req.query.userId;
    if (!userId) {
      return res
        .status(400)
        .send({ success: false, message: "User ID is required" });
    }

    const orders = await ordersCollection
      .find({ userId: userId })
      .toArray();

    if (orders.length === 0) {
      return res.send({ success: true, data: [] });
    }

    const artworkIds = orders.map((order) => {
      const id = order.artworkId || order.artId;
      return ObjectId.isValid(id) ? new ObjectId(id) : id;
    });

    const boughtArtworks = await artworksCollection
      .find({ _id: { $in: artworkIds } })
      .toArray();

    res.send({ success: true, data: boughtArtworks });
  } catch (error) {
    console.error("Bought Artworks Error:", error);
    res
      .status(500)
      .send({ success: false, message: "Failed to fetch bought artworks" });
  }
});

// ==========================================
// SUBSCRIPTION & STRIPE PAYMENT ROUTES
// ==========================================

app.get("/api/user/subscription", verifyToken, async (req, res) => {
  try {
    const authenticatedUserId = getAuthenticatedUserId(req);
    const requestedUserId = req.query.userId;

    if (!isValidUserId(authenticatedUserId)) {
      return res.status(401).send({
        success: false,
        message: "Invalid authentication",
      });
    }

    if (requestedUserId !== authenticatedUserId) {
      return res.status(403).send({
        success: false,
        message: "You cannot access another user's subscription",
      });
    }

    const user = await usersCollection.findOne({
      _id: new ObjectId(authenticatedUserId),
    });

    if (!user) {
      return res.status(404).send({
        success: false,
        message: "User not found",
      });
    }

    const tier = user.subscriptionTier || "Free";
    const maxPurchases =
      tier === "Pro" ? 9 : tier === "Premium" ? "Unlimited" : 3;

    return res.send({
      success: true,
      tier,
      maxPurchases,
      subscriptionStatus: user.subscriptionStatus || "inactive",
    });
  } catch (error) {
    console.error("Get Subscription Error:", error);
    return res.status(500).send({
      success: false,
      message: "Failed to fetch subscription",
    });
  }
});

app.post("/api/create-subscription-session", verifyToken, async (req, res) => {
  try {
    const authenticatedUserId = getAuthenticatedUserId(req);
    const { userId, tier } = req.body;

    if (
      !isValidUserId(authenticatedUserId) ||
      !userId ||
      userId !== authenticatedUserId ||
      !isValidUserId(userId)
    ) {
      return res.status(401).send({
        success: false,
        message: "Invalid authentication",
      });
    }

    if (!["Pro", "Premium"].includes(tier)) {
      return res.status(400).send({
        success: false,
        message: "Invalid subscription tier",
      });
    }

    const user = await usersCollection.findOne({
      _id: new ObjectId(authenticatedUserId),
    });

    if (!user) {
      return res.status(404).send({
        success: false,
        message: "User not found",
      });
    }

    if (!user.email) {
      return res.status(400).send({
        success: false,
        message: "User email not found",
      });
    }

    const subscriptionPrices = {
      Pro: 999,
      Premium: 1999,
    };

    const amount = subscriptionPrices[tier];
    const CLIENT_URL = process.env.BETTER_AUTH_URL;

    if (!CLIENT_URL) {
      return res.status(500).send({
        success: false,
        message: "CLIENT_URL is not configured",
      });
    }

    const subscriptionMetadata = {
      paymentType: "subscription",
      userId: authenticatedUserId,
      tier: tier,
    };

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [
        {
          price_data: {
            currency: "usd",
            product_data: {
              name: `${tier} Subscription`,
              description: `${tier} monthly subscription for ArtHub`,
            },
            unit_amount: amount,
            recurring: {
              interval: "month",
            },
          },
          quantity: 1,
        },
      ],
      customer_email: user.email,
      metadata: subscriptionMetadata,
      subscription_data: {
        metadata: subscriptionMetadata,
      },
      success_url: `${CLIENT_URL}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${CLIENT_URL}/dashboard/user/subscription`,
    });

    return res.status(200).send({
      success: true,
      message: "Subscription checkout created successfully",
      url: session.url,
      sessionId: session.id,
    });
  } catch (error) {
    console.error("CREATE SUBSCRIPTION ERROR:", error);
    return res.status(500).send({
      success: false,
      message: error.message || "Failed to create subscription session",
    });
  }
});

app.put("/api/user/subscription", verifyToken, async (req, res) => {
  try {
    const authenticatedUserId = getAuthenticatedUserId(req);
    const { userId, tier } = req.body;

    if (!isValidUserId(authenticatedUserId)) {
      return res.status(401).send({
        success: false,
        message: "Invalid authentication",
      });
    }

    if (userId !== authenticatedUserId) {
      return res.status(403).send({
        success: false,
        message: "Unauthorized user",
      });
    }

    if (tier !== "Free") {
      return res.status(400).send({
        success: false,
        message: "Paid plans must be purchased through Stripe",
      });
    }

    const user = await usersCollection.findOne({
      _id: new ObjectId(authenticatedUserId),
    });

    if (!user) {
      return res.status(404).send({
        success: false,
        message: "User not found",
      });
    }

    if (user.stripeSubscriptionId) {
      try {
        const subscription = await stripe.subscriptions.retrieve(
          user.stripeSubscriptionId
        );

        if (["active", "trialing", "past_due"].includes(subscription.status)) {
          await stripe.subscriptions.cancel(user.stripeSubscriptionId);
        }
      } catch (error) {
        console.error("Cancel Subscription Error:", error);
        return res.status(500).send({
          success: false,
          message: "Could not cancel existing subscription",
        });
      }
    }

    await usersCollection.updateOne(
      { _id: new ObjectId(authenticatedUserId) },
      {
        $set: {
          subscriptionTier: "Free",
          subscriptionStatus: "canceled",
          updatedAt: new Date(),
        },
        $unset: {
          stripeSubscriptionId: "",
        },
      }
    );

    return res.send({
      success: true,
      message: "Successfully switched to Free tier",
      tier: "Free",
    });
  } catch (error) {
    console.error("Update Subscription Error:", error);
    return res.status(500).send({
      success: false,
      message: "Failed to update subscription",
    });
  }
});

app.post("/api/verify-payment", verifyToken, async (req, res) => {
  try {
    const authenticatedUserId = getAuthenticatedUserId(req);
    const { sessionId } = req.body;

    if (!isValidUserId(authenticatedUserId)) {
      return res.status(401).send({
        success: false,
        message: "Invalid authentication",
      });
    }

    if (
      !sessionId ||
      typeof sessionId !== "string" ||
      !sessionId.startsWith("cs_")
    ) {
      return res.status(400).send({
        success: false,
        message: "Invalid Session ID",
      });
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId, {
      expand: ["subscription"],
    });

    const metadata = session.metadata || {};
    const paymentType =
      metadata.paymentType ||
      (session.mode === "subscription"
        ? "subscription"
        : session.mode === "payment"
        ? "purchase"
        : undefined);

    const userId = metadata.userId;
    const tier = metadata.tier;
    const artistId = metadata.artistId;
    const artworkId = metadata.artworkId;

    if (!userId || userId !== authenticatedUserId || !isValidUserId(userId)) {
      return res.status(403).send({
        success: false,
        message: "Unauthorized payment verification",
      });
    }

    if (
      session.payment_status !== "paid" &&
      session.payment_status !== "no_payment_required"
    ) {
      return res.status(400).send({
        success: false,
        message: "Payment not completed",
      });
    }

    const existingOrder = await ordersCollection.findOne({
      transactionId: session.id,
    });

    if (session.mode === "subscription" && paymentType === "subscription") {
      if (!["Pro", "Premium"].includes(tier)) {
        return res.status(400).send({
          success: false,
          message: "Invalid subscription tier",
        });
      }

      const subscription =
        typeof session.subscription === "string"
          ? await stripe.subscriptions.retrieve(session.subscription)
          : session.subscription;

      if (
        !subscription ||
        !["active", "trialing"].includes(subscription.status)
      ) {
        return res.status(400).send({
          success: false,
          message: "Subscription is not active",
        });
      }

      const user = await usersCollection.findOne({
        _id: new ObjectId(userId),
      });

      if (!user) {
        return res.status(404).send({
          success: false,
          message: "User not found",
        });
      }

      const subscriptionRecord = {
        type: "subscription",
        tier: tier,
        userId: userId,
        userEmail:
          session.customer_details?.email ||
          session.customer_email ||
          user.email ||
          "",
        price: (session.amount_total || 0) / 100,
        transactionId: session.id,
        stripeSubscriptionId: subscription.id,
        status: "paid",
        createdAt: new Date(),
      };

      if (!existingOrder) {
        await ordersCollection.insertOne(subscriptionRecord);
      }

      await usersCollection.updateOne(
        { _id: new ObjectId(userId) },
        {
          $set: {
            subscriptionTier: tier,
            subscriptionStatus: subscription.status,
            stripeSubscriptionId: subscription.id,
            updatedAt: new Date(),
          },
        }
      );

      const oldSubscriptionId = user.stripeSubscriptionId;
      if (oldSubscriptionId && oldSubscriptionId !== subscription.id) {
        try {
          const oldSubscription =
            await stripe.subscriptions.retrieve(oldSubscriptionId);

          if (
            ["active", "trialing", "past_due"].includes(oldSubscription.status)
          ) {
            await stripe.subscriptions.cancel(oldSubscriptionId);
          }
        } catch (error) {
          console.error("Old Subscription Cancellation Error:", error.message);
        }
      }

      return res.status(200).send({
        success: true,
        type: "subscription",
        tier: tier,
        message: `Subscription ${tier} activated successfully!`,
      });
    }

    if (session.mode === "payment" && paymentType === "purchase") {
      if (!isValidUserId(artistId) || !isValidUserId(artworkId)) {
        return res.status(400).send({
          success: false,
          message: "Invalid artwork or artist ID",
        });
      }

      const artwork = await artworksCollection.findOne({
        _id: new ObjectId(artworkId),
      });

      if (!artwork) {
        return res.status(404).send({
          success: false,
          message: "Artwork not found",
        });
      }

      if (!existingOrder) {
        const newOrder = {
          type: "purchase",
          artworkId: artworkId,
          artworkTitle: artwork.title || "Artwork",
          artworkImage: artwork.image || "",
          userId: userId,
          artistId: artistId,
          price: (session.amount_total || 0) / 100,
          transactionId: session.id,
          status: "paid",
          createdAt: new Date(),
        };

        await ordersCollection.insertOne(newOrder);

        await artworksCollection.updateOne(
          { _id: new ObjectId(artworkId) },
          {
            $set: {
              isSold: true,
              status: "Sold",
            },
          }
        );
      }

      return res.status(200).send({
        success: true,
        type: "purchase",
        message: "Artwork payment verified successfully!",
      });
    }

    return res.status(400).send({
      success: false,
      message: "Invalid payment type or session mode",
      debug: {
        mode: session.mode,
        paymentType: paymentType || null,
      },
    });
  } catch (error) {
    console.error("VERIFY PAYMENT ERROR:", error);
    return res.status(500).send({
      success: false,
      message: error.message || "Payment verification failed",
    });
  }
});

app.patch("/api/user/profile", verifyToken, async (req, res) => {
  try {
    const { userId, name } = req.body;

    if (!userId || !name?.trim()) {
      return res.status(400).send({
        success: false,
        message: "User ID and Name are required",
      });
    }

    if (!ObjectId.isValid(userId)) {
      return res.status(400).send({
        success: false,
        message: "Invalid User ID",
      });
    }

    const result = await usersCollection.updateOne(
      { _id: new ObjectId(userId) },
      {
        $set: {
          name: name,
          updatedAt: new Date(),
        },
      }
    );

    if (result.matchedCount === 0) {
      return res.status(404).send({
        success: false,
        message: "User not found",
      });
    }

    res.send({
      success: true,
      message: "Profile updated successfully",
      data: result,
    });
  } catch (error) {
    console.error("Update Profile Error:", error);
    res.status(500).send({
      success: false,
      message: "Failed to update profile",
    });
  }
});

app.get("/api/admin/dashboard", verifyToken, verifyAdmin, async (req, res) => {
  try {
    const totalUsers = await usersCollection.countDocuments({ role: "user" });
    const totalArtists = await usersCollection.countDocuments({ role: "artist" });
    const totalArtworks = await artworksCollection.countDocuments();
    const totalArtworksSold = await ordersCollection.countDocuments({
      status: "paid",
    });

    const revenueResult = await ordersCollection
      .aggregate([
        { $match: { status: "paid" } },
        { $group: { _id: null, totalRevenue: { $sum: "$price" } } },
      ])
      .toArray();

    const totalRevenue = revenueResult[0]?.totalRevenue || 0;

    const users = await usersCollection
      .find({})
      .project({ password: 0, hashedPassword: 0 })
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    const artworks = await artworksCollection
      .find({})
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    const transactions = await ordersCollection
      .find({})
      .sort({ createdAt: -1 })
      .limit(100)
      .toArray();

    const salesChart = await ordersCollection
      .aggregate([
        {
          $match: {
            status: "paid",
            createdAt: { $type: "date" },
          },
        },
        {
          $group: {
            _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
            sales: { $sum: 1 },
            revenue: { $sum: "$price" },
          },
        },
        { $sort: { _id: 1 } },
        { $limit: 30 },
      ])
      .toArray();

    const categoryChart = await artworksCollection
      .aggregate([
        { $group: { _id: "$category", total: { $sum: 1 } } },
        { $sort: { total: -1 } },
      ])
      .toArray();

    res.status(200).json({
      success: true,
      stats: {
        totalUsers,
        totalArtists,
        totalArtworks,
        totalArtworksSold,
        totalRevenue,
      },
      users,
      artworks,
      transactions,
      charts: {
        sales: salesChart.map((item) => ({
          name: item._id,
          amount: item.revenue || 0,
        })),
        categories: categoryChart.map((item) => ({
          name: item._id || "Uncategorized",
          value: item.total || 0,
        })),
      },
    });
  } catch (error) {
    console.error("Admin Dashboard Error:", error);
    res.status(500).json({
      success: false,
      message: "Failed to load admin dashboard",
    });
  }
});

// ==========================================
// SERVER START & VERCEL EXPORT
// ==========================================

if (process.env.NODE_ENV !== "production") {
  app.listen(port, () => {
    console.log(`Server running on port ${port}`);
  });
}

module.exports = app;