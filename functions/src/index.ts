import * as functions from "firebase-functions";
import * as admin from "firebase-admin";
import {FieldValue} from "firebase-admin/firestore";
import express, {Request, Response} from "express";
import cors from "cors";

admin.initializeApp();
const db = admin.firestore();
// const FieldValue = admin.firestore.FieldValue;

const app = express();
app.use(cors({origin: true}));

// Middleware để xử lý JSON
app.use(express.json({limit: "50mb"}));

// Export express app as a Firebase Function với cấu hình timeout và bộ nhớ
export const api = functions.https.onRequest(
  {
    timeoutSeconds: 540, // Tối đa 9 phút
    memory: "1GiB", // Tăng bộ nhớ nếu cần
  },
  app
);

app.post("/register", async (req: Request, res: Response) => {
  const {username, fcmToken} = req.body;
  try {
    if (!username) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Missing username"
      );
    }

    // Kiểm tra username đã tồn tại chưa
    const existingUser = await db
      .collection("users")
      .where("username", "==", username)
      .limit(1)
      .get();

    if (!existingUser.empty) {
      throw new functions.https.HttpsError(
        "already-exists",
        "Username already exists"
      );
    }

    const docRef = db.collection("users").doc();
    // Cập nhật Firestore
    await docRef.set({
      username,
      fcmToken,
      createdAt: FieldValue.serverTimestamp(),
    });

    return res.status(200).json({
      success: true,
      userId: docRef.id,
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: "Đăng ký không thành công, liên hệ Admin",
    });
  }
});

app.get("/leaderboard", async (req: Request, res: Response) => {
  try {
    const snapshot = await db
      .collection("leaderboard")
      .orderBy("stars", "desc")
      .limit(10)
      .get();

    const top10 = snapshot.docs.map((doc, index) => {
      const data = doc.data();
      const totalGames = data.totalGames || 0;
      const winGames = data.winGames || 0;

      let winRate = 0;
      if (totalGames > 0) {
        winRate = Math.round((winGames / totalGames) * 100);
      }

      return {
        rank: index + 1,
        name: data.username || "Anonymous",
        stars: data.stars || 0,
        winRate: `${winRate}%`,
      };
    });

    return res.status(200).json({
      success: true,
      list: top10,
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: "Không lấy được danh sách, liên hệ Admin",
    });
  }
});

app.post("/leaderboard", async (req: Request, res: Response) => {
  const {userId, username, stars, totalGames, winGames} = req.body;

  try {
    if (!userId) {
      throw new functions.https.HttpsError("invalid-argument", "Missing user");
    }

    // Cập nhật Firestore
    const docRef = db.collection("leaderboard").doc(userId);
    await docRef.set(
      {
        username,
        stars,
        totalGames,
        winGames,
        lastPlayed: FieldValue.serverTimestamp(),
      },
      {merge: true}
    );
    const snapshot = await db
      .collection("leaderboard")
      .orderBy("stars", "desc")
      .limit(10)
      .get();

    const top10 = snapshot.docs.map((doc, index) => ({
      userId: doc.id,
      ...doc.data(),
      rank: index + 1,
    }));

    const currentUser = top10.find((u) => u.userId === userId);
    if (currentUser) {
      const rank = currentUser.rank;

      // 🎉 Send congratulations to the user
      const userDoc = await db.collection("users").doc(userId).get();
      const fcmToken = userDoc.get("fcmToken");
      if (fcmToken) {
        await admin.messaging().send({
          token: fcmToken,
          notification: {
            title: "Congratulations!",
            body: `You just reached rank #${rank} in the Top 10!`,
          },
        });
      }

      // 📢 Notify other users
      const otherUsers = await db.collection("users").get();
      const tokens: string[] = [];
      otherUsers.forEach((doc) => {
        if (doc.id !== userId && doc.get("fcmToken")) {
          tokens.push(doc.get("fcmToken"));
        }
      });

      if (tokens.length > 0) {
        await admin.messaging().sendEachForMulticast({
          tokens,
          notification: {
            title: "New Challenge!",
            body: `${username} just climbed to rank #${rank} in the Top 10. Can you beat their record? Join now!`,
          },
        });
      }
    }

    return res.status(200).json({
      success: true,
    });
  } catch (error: any) {
    console.log("Errors leaderboard:", error);

    return res.status(500).json({
      success: false,
      message: "Cập nhật không thành công, liên hệ Admin",
    });
  }
});

app.get("/leaderboard/:userId", async (req: Request, res: Response) => {
  const {userId} = req.params;
  try {
    if (!userId) {
      throw new functions.https.HttpsError(
        "invalid-argument",
        "Missing userId"
      );
    }

    // Lấy user hiện tại
    const userDoc = await db.collection("leaderboard").doc(userId).get();
    if (!userDoc.exists) {
      throw new functions.https.HttpsError(
        "not-found",
        "User not found in leaderboard"
      );
    }

    const userData = userDoc.data();
    const userStars = userData?.stars ?? 0;

    // Đếm số user có stars > userStars
    const higherUsers = await db
      .collection("leaderboard")
      .where("stars", ">", userStars)
      .get();

    // Thứ tự rank = số người có stars cao hơn + 1
    const rank = higherUsers.size + 1;

    return res.status(200).json({
      success: true,
      profile: {
        id: userId,
        username: userData?.username,
        stars: userStars,
        rank,
      },
    });
  } catch (error: any) {
    return res.status(500).json({
      success: false,
      message: "Không lấy được danh sách, liên hệ Admin",
    });
  }
});
