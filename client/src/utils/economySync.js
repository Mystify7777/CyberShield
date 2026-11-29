import API from "../services/api";
import { updateCachedUserProfile } from "./profileCache";

export const syncUserCoins = async () => {
  try {
    const { data } = await API.get("/users/profile");
    if (data.user) {
      updateCachedUserProfile({
        coins: data.user.coins,
        dailyCoins: data.user.dailyCoins
      });
    }
  } catch {
    // Keep UI resilient if profile refresh fails.
  }
};
