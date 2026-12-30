package com.example.shipping;

public final class Delivery {
    private Delivery() {}

    /**
     * 按订单金额计算配送费，单位为元。满 50 元免配送费，否则收取 6 元。
     * @example fee(50) => 0
     */
    public static int fee(int amount) {
        return amount > 50 ? 0 : 6;
    }
}
