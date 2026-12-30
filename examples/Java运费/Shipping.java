public class Shipping {
    public static int fee(int total) {
        return total > 50 ? 0 : 6;
    }
}
