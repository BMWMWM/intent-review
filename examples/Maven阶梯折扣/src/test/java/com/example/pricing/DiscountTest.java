package com.example.pricing;

import org.junit.Test;

import static org.junit.Assert.assertEquals;

public class DiscountTest {
    @Test
    public void 小额订单没有优惠() {
        assertEquals(0, Discount.discount(80));
    }

    @Test
    public void 达到第一档减十元() {
        assertEquals(10, Discount.discount(150));
    }

    @Test
    public void 达到第二档只取最高优惠() {
        assertEquals(25, Discount.discount(220));
    }
}
