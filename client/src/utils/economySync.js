import API from "../services/api";
import { updateCachedProfile } from "../services/profileStore";

export const syncUserCoins = async () => {
  try {
    const { data } = await API.get("/users/profile");
    if (data.user) {
      updateCachedProfile({
        coins: data.user.coins,
        dailyCoins: data.user.dailyCoins
      });
    }
  } catch {
    // Keep UI resilient if profile refresh fails.
  }
};
