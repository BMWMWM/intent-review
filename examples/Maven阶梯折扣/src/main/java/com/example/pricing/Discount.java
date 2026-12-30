package com.example.pricing;

public final class Discount {
    private Discount() {}

    /**
     * 按订单金额计算优惠，单位为元。满 100 元减 10 元，满 200 元减 25 元，两档不叠加。
     * @example discount(100) => 10
     */
    public static int discount(int amount) {
        if (amount >= 200) {
            return 25;
        }
        if (amount > 100) {
            return 10;
        }
        return 0;
    }
}
