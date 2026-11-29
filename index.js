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
      : "BETTER_AUTH_URL/api/auth/jwks",
  ),
);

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

const isValidTier = (tier) => {
  return ["Free", "Pro", "Premium"].includes(tier);
};

module.exports = verifyToken;

async function connectToMongoDB() {
  try {
    await client.connect();
    const db = client.db("arthub");
    const artworksCollection = db.collection("artworks");
    const ordersCollection = db.collection("seles");
    const usersCollection = db.collection("user");
    const reviewsCollection = db.collection("reviews");

    // ======================================
    // ADMIN AUTHENTICATION MIDDLEWARE
    // ======================================

    const verifyAdmin = async (req, res, next) => {
      try {
        // প্রথমে JWT verify হবে
        const email = req.user?.email;
        const tokenUserId = req.user?.sub || req.user?.id;

        let adminUser = null;

        // Email দিয়ে user খোঁজা
        if (email) {
          adminUser = await usersCollection.findOne({ email });
        }

        // Email না থাকলে ID দিয়ে খোঁজা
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
        // console.log("Artwork API Hit!");

        const artworkData = req.body;

        const result = await artworksCollection.insertOne({
          ...artworkData,
          createdAt: new Date(),
        });

        console.log(result, "creat artwork data");

        res.status(201).json({
          success: true,
          message: "Artwork added successfully",
          result,
        });
      } catch (error) {
        // console.error("Create Artwork Error:", error);

        res.status(500).json({
          success: false,
          message: error.message,
        });
      }
    });

    // নির্দিষ্ট একটি আর্টওয়ার্কের ডাটা পাওয়ার API
    app.get("/api/artworks/:id", verifyToken, async (req, res) => {
      try {
        const id = req.params.id;

        // আইডি সঠিক ফরম্যাটে আছে কি না এবং ডাটাবেসে কালেকশন ঠিক আছে কি না চেক করুন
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

        // Validate ObjectId
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({
            success: false,
            message: "Invalid Artwork ID",
          });
        }

        const filter = {
          _id: new ObjectId(id),
        };

        const updateDoc = {
          $set: {
            title: updatedData.title,
            category: updatedData.category,
            description: updatedData.description,
            price: Number(updatedData.price),
            stock: Number(updatedData.stock),
            ...(updatedData.image && {
              image: updatedData.image,
            }),
            updatedAt: new Date(),
          },
        };

        const result = await artworksCollection.updateOne(filter, updateDoc);

        // Artwork not found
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

    app.get("/api/sales", async (req, res) => {
      try {
        const artistId = req.query.artistId;
        console.log("Frontend theke asha artistId:", artistId); // 👈 এটি টার্মিনালে দেখুন

        if (!artistId) {
          return res
            .status(400)
            .send({ success: false, message: "Artist ID is required" });
        }

        // ডাটাবেজে সব অর্ডার কী অবস্থায় আছে তা দেখতে এটিও লগ করতে পারেন
        const allOrders = await ordersCollection.find({}).toArray();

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

        // ইউজারের আইডি দিয়ে অর্ডারগুলো খোঁজা (নতুন অর্ডারগুলো আগে দেখাবে)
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

    // ইউজারের সাবস্ক্রিপশন স্ট্যাটাস পাওয়ার জন্য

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

    app.post("/api/create-subscription-session",verifyToken,async (req, res) => {
        try {
          // 1. Get authenticated user
          const authenticatedUserId = getAuthenticatedUserId(req);
          const { userId, tier } = req.body;

          // 2. Authentication validation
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

          // 3. Validate subscription tier
          if (!["Pro", "Premium"].includes(tier)) {
            return res.status(400).send({
              success: false,
              message: "Invalid subscription tier",
            });
          }

          // 4. Get user from database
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

          // 5. Subscription prices (USD cents)
          const subscriptionPrices = {
            Pro: 999,
            Premium: 1999,
          };

          const amount = subscriptionPrices[tier];

          if (!Number.isInteger(amount)) {
            return res.status(400).send({
              success: false,
              message: "Invalid subscription price",
            });
          }

          const CLIENT_URL = process.env.BETTER_AUTH_URL;

          // 6. Check CLIENT_URL
          if (!CLIENT_URL) {
            return res.status(500).send({
              success: false,
              message: "CLIENT_URL is not configured",
            });
          }

          // 7. Subscription metadata
          const subscriptionMetadata = {
            paymentType: "subscription",
            userId: authenticatedUserId,
            tier: tier,
          };

          // 8. Create Stripe Checkout Session (ONLY ONCE)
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

          // 9. Debug log
          console.log("SUBSCRIPTION SESSION CREATED:", {
            id: session.id,
            mode: session.mode,
            metadata: session.metadata,
            url: session.url,
          });

          // 10. Send checkout URL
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
      },
    );

    // ৩. সাবস্ক্রিপশন আপডেট করার API (PUT)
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

        // Only Free downgrade is allowed through this API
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

        // Cancel existing Stripe subscription
        if (user.stripeSubscriptionId) {
          try {
            const subscription = await stripe.subscriptions.retrieve(
              user.stripeSubscriptionId,
            );

            if (
              ["active", "trialing", "past_due"].includes(subscription.status)
            ) {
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
          },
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
        // 1. Authentication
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

        // 2. Retrieve Stripe session
        const session = await stripe.checkout.sessions.retrieve(sessionId, {
          expand: ["subscription"],
        });

        console.log("VERIFY SESSION:", {
          id: session.id,
          mode: session.mode,
          payment_status: session.payment_status,
          metadata: session.metadata,
        });

        // 3. Read metadata
        const metadata = session.metadata || {};

        // metadata-তে paymentType না থাকলে Stripe-এর mode থেকে বুঝে নেবে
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
        // 4. Verify ownership
        if (
          !userId ||
          userId !== authenticatedUserId ||
          !isValidUserId(userId)
        ) {
          return res.status(403).send({
            success: false,
            message: "Unauthorized payment verification",
          });
        }

        // 5. Check payment status
        if (
          session.payment_status !== "paid" &&
          session.payment_status !== "no_payment_required"
        ) {
          return res.status(400).send({
            success: false,
            message: "Payment not completed",
          });
        }

        // 6. Check existing transaction
        const existingOrder = await ordersCollection.findOne({
          transactionId: session.id,
        });

        // ==================================
        // SUBSCRIPTION PAYMENT
        // ==================================

        if (session.mode === "subscription" && paymentType === "subscription") {
          if (!["Pro", "Premium"].includes(tier)) {
            return res.status(400).send({
              success: false,
              message: "Invalid subscription tier",
            });
          }

          // Retrieve subscription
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

          // Find user
          const user = await usersCollection.findOne({
            _id: new ObjectId(userId),
          });

          if (!user) {
            return res.status(404).send({
              success: false,
              message: "User not found",
            });
          }

          // Prepare subscription record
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

          // Save transaction only once
          if (!existingOrder) {
            await ordersCollection.insertOne(subscriptionRecord);
          }

          // Update user subscription
          await usersCollection.updateOne(
            { _id: new ObjectId(userId) },
            {
              $set: {
                subscriptionTier: tier,
                subscriptionStatus: subscription.status,
                stripeSubscriptionId: subscription.id,
                updatedAt: new Date(),
              },
            },
          );

          // Cancel previous subscription if different
          const oldSubscriptionId = user.stripeSubscriptionId;

          if (oldSubscriptionId && oldSubscriptionId !== subscription.id) {
            try {
              const oldSubscription =
                await stripe.subscriptions.retrieve(oldSubscriptionId);

              if (
                ["active", "trialing", "past_due"].includes(
                  oldSubscription.status,
                )
              ) {
                await stripe.subscriptions.cancel(oldSubscriptionId);
              }
            } catch (error) {
              console.error(
                "Old Subscription Cancellation Error:",
                error.message,
              );
            }
          }

          return res.status(200).send({
            success: true,
            type: "subscription",
            tier: tier,
            message: `Subscription ${tier} activated successfully!`,
          });
        }

        // ==================================
        // ARTWORK PURCHASE
        // ==================================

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
              },
            );
          }

          return res.status(200).send({
            success: true,
            type: "purchase",
            message: "Artwork payment verified successfully!",
          });
        }

        // Invalid session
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

        console.log(req.body, "user profile update");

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
          },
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

    // dashboard ar api
    app.get("/api/admin/dashboard",verifyToken,verifyAdmin,
      async (req, res) => {
        try {
          // Total users
          const totalUsers = await usersCollection.countDocuments({
            role: "user",
          });

          // Total artists
          const totalArtists = await usersCollection.countDocuments({
            role: "artist",
          });

          // Total artworks
          const totalArtworks = await artworksCollection.countDocuments();

          // Total artworks sold
          const totalArtworksSold = await ordersCollection.countDocuments({
            status: "paid",
          });

          // Total revenue
          const revenueResult = await ordersCollection
            .aggregate([
              {
                $match: {
                  status: "paid",
                },
              },
              {
                $group: {
                  _id: null,
                  totalRevenue: {
                    $sum: "$price",
                  },
                },
              },
            ])
            .toArray();

          const totalRevenue = revenueResult[0]?.totalRevenue || 0;

          // All users
          const users = await usersCollection
            .find({})
            .project({
              password: 0,
              hashedPassword: 0,
            })
            .sort({ createdAt: -1 })
            .limit(100)
            .toArray();

          // All artworks
          const artworks = await artworksCollection
            .find({})
            .sort({ createdAt: -1 })
            .limit(100)
            .toArray();

          // All transactions
          const transactions = await ordersCollection
            .find({})
            .sort({ createdAt: -1 })
            .limit(100)
            .toArray();

          // Sales chart
          const salesChart = await ordersCollection
            .aggregate([
              {
                $match: {
                  status: "paid",
                  createdAt: {
                    $type: "date",
                  },
                },
              },
              {
                $group: {
                  _id: {
                    $dateToString: {
                      format: "%Y-%m-%d",
                      date: "$createdAt",
                    },
                  },
                  sales: {
                    $sum: 1,
                  },
                  revenue: {
                    $sum: "$price",
                  },
                },
              },
              {
                $sort: {
                  _id: 1,
                },
              },
              {
                $limit: 30,
              },
            ])
            .toArray();

          // Category chart
          const categoryChart = await artworksCollection
            .aggregate([
              {
                $group: {
                  _id: "$category",
                  total: {
                    $sum: 1,
                  },
                },
              },
              {
                $sort: {
                  total: -1,
                },
              },
            ])
            .toArray();

          // Send response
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
              // Sales Trend Chart
              sales: salesChart.map((item) => ({
                name: item._id,
                amount: item.revenue || 0,
              })),

              // Artworks by Category Chart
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
            error: error.message,
          });
        }
      },
    );

    // ======================================
    // ADMIN: MANAGE USERS
    // ======================================

    app.get("/api/admin/users", verifyToken, verifyAdmin, async (req, res) => {
      try {
        const users = await usersCollection
          .find({})
          .project({
            password: 0,
            hashedPassword: 0,
          })
          .sort({ createdAt: -1 })
          .toArray();

        res.json({
          success: true,
          data: users,
        });
      } catch (error) {
        console.error("Admin Users Error:", error);

        res.status(500).json({
          success: false,
          message: "Failed to fetch users",
        });
      }
    });

    // ======================================
    // ADMIN: UPDATE USER ROLE
    // ======================================

    app.put("/api/admin/users/role",verifyToken,verifyAdmin,
      async (req, res) => {
        try {
          const { userId, role } = req.body;

          const allowedRoles = ["user", "artist", "admin"];

          if (!userId || !ObjectId.isValid(userId)) {
            return res.status(400).json({
              success: false,
              message: "Invalid user ID",
            });
          }

          if (!allowedRoles.includes(role)) {
            return res.status(400).json({
              success: false,
              message: "Invalid role",
            });
          }

          // Prevent accidental self-demotion
          if (req.admin._id.toString() === userId && role !== "admin") {
            return res.status(400).json({
              success: false,
              message: "You cannot remove your own admin role",
            });
          }

          const result = await usersCollection.updateOne(
            { _id: new ObjectId(userId) },
            {
              $set: {
                role,
                updatedAt: new Date(),
              },
            },
          );

          if (result.matchedCount === 0) {
            return res.status(404).json({
              success: false,
              message: "User not found",
            });
          }

          res.json({
            success: true,
            message: `User role updated to ${role}`,
          });
        } catch (error) {
          console.error("Update Role Error:", error);

          res.status(500).json({
            success: false,
            message: "Failed to update user role",
          });
        }
      },
    );

    // ======================================
    // ADMIN: MANAGE ALL ARTWORKS
    // ======================================

    app.get("/api/admin/artworks",verifyToken,verifyAdmin,
      async (req, res) => {
        try {
          const artworks = await artworksCollection
            .find({})
            .sort({ createdAt: -1 })
            .toArray();

          res.json({
            success: true,
            data: artworks,
          });
        } catch (error) {
          console.error("Admin Artworks Error:", error);

          res.status(500).json({
            success: false,
            message: "Failed to fetch artworks",
          });
        }
      },
    );

    // ======================================
    // ADMIN: DELETE ARTWORK
    // ======================================

    app.delete("/api/admin/artworks/:id",verifyToken,verifyAdmin,
      async (req, res) => {
        try {
          const { id } = req.params;

          if (!ObjectId.isValid(id)) {
            return res.status(400).json({
              success: false,
              message: "Invalid artwork ID",
            });
          }

          const result = await artworksCollection.deleteOne({
            _id: new ObjectId(id),
          });

          if (result.deletedCount === 0) {
            return res.status(404).json({
              success: false,
              message: "Artwork not found",
            });
          }

          res.json({
            success: true,
            message: "Artwork deleted successfully",
          });
        } catch (error) {
          console.error("Admin Delete Artwork Error:", error);

          res.status(500).json({
            success: false,
            message: "Failed to delete artwork",
          });
        }
      },
    );

    // ======================================
    // ADMIN: ALL TRANSACTIONS
    // ======================================

    app.get("/api/admin/transactions",verifyToken,verifyAdmin,
      async (req, res) => {
        try {
          const transactions = await ordersCollection
            .find({})
            .sort({ createdAt: -1 })
            .toArray();

          res.json({
            success: true,
            data: transactions,
          });
        } catch (error) {
          console.error("Admin Transactions Error:", error);

          res.status(500).json({
            success: false,
            message: "Failed to fetch transactions",
          });
        }
      },
    );

    // ১. Home Page-এর জন্য শুধু ৬টি আর্টওয়ার্ক
    app.get("/api/home-data", async (req, res) => {
      try {
        const featuredArtworks = await artworksCollection
          .find()
          .sort({ _id: -1 })
          .limit(6) // এখানে ৬টি লিমিট দেওয়া আছে
          .toArray();

        res.send({ success: true, featuredArtworks });
      } catch (error) {
        res
          .status(500)
          .send({ success: false, message: "Failed to load home data" });
      }
    });

    app.get("/api/all/artworks", async (req, res) => {
      try {
        const { search, category } = req.query;
        let query = {};

        // সার্চ বা ক্যাটাগরি থাকলে কুয়েরিতে শর্ত যোগ হবে
        if (search) {
          query.title = { $regex: search, $options: "i" };
        }
        if (category && category !== "All") {
          query.category = { $regex: `^${category}$`, $options: "i" };
        }

        // এখন এই query দিয়ে ডাটাবেস থেকে ফিল্টার করে ডাটা আনা হবে
        const artworks = await artworksCollection
          .find(query)
          .sort({ _id: -1 })
          .toArray();

        res.send({
          success: true,
          artworks,
        });
      } catch (error) {
        console.error("Get Artworks Error:", error);
        res.status(500).send({
          success: false,
          message: "Failed to fetch artworks",
        });
      }
    });

    app.get("/api/all/artworks/:id", async (req, res) => {
      try {
        const id = req.params.id;
        if (!ObjectId.isValid(id)) {
          return res.status(400).send({
            success: false,
            message: "Invalid artwork ID",
          });
        }

        const query = { _id: new ObjectId(id) };
        const artwork = await artworksCollection.findOne(query);

        if (!artwork) {
          return res.status(404).send({
            success: false,
            message: "Artwork not found",
          });
        }

        res.send({
          success: true,
          artwork,
        });
      } catch (error) {
        console.error("Get Single Artwork Error:", error);
        res.status(500).send({
          success: false,
          message: "Failed to fetch artwork details",
        });
      }
    });

    app.get("/api/artworks/:id/reviews", async (req, res) => {
      try {
        const artworkId = req.params.id;
        const reviews = await reviewsCollection
          .find({ artworkId })
          .sort({ createdAt: -1 })
          .toArray();

        res.send({ success: true, data: reviews });
      } catch (error) {
        console.error("Get Reviews Error:", error);
        res
          .status(500)
          .send({ success: false, message: "Failed to fetch reviews" });
      }
    });

    // নতুন রিভিউ যোগ করা
    app.post("/api/artworks/:id/reviews", verifyToken, async (req, res) => {
      try {
        const artworkId = req.params.id;
        const { userName, userImage, rating, comment } = req.body;

        if (!comment || !comment.trim()) {
          return res
            .status(400)
            .send({ success: false, message: "Comment text is required" });
        }

        const newReview = {
          artworkId,
          userName: userName || "Anonymous User",
          userImage: userImage || null,
          rating: Math.min(5, Math.max(1, Number(rating) || 5)),
          comment: comment.trim(),
          createdAt: new Date(),
        };

        const result = await reviewsCollection.insertOne(newReview);

        res.status(201).send({
          success: true,
          message: "Review added successfully",
          review: { ...newReview, _id: result.insertedId },
        });
      } catch (error) {
        console.error("Add Review Error:", error);
        res
          .status(500)
          .send({ success: false, message: "Failed to add review" });
      }
    });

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

    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

async function disconnectFromMongoDB() {
  await client.close();
}

async function startServer() {
  await connectToMongoDB();

  app.get("/", (req, res) => {
    res.send("Server is running and connected to DB!");
  });

  app.listen(port, () => {
    console.log(`Server is running on port ${port}`);
  });
}

startServer().catch(console.dir);
