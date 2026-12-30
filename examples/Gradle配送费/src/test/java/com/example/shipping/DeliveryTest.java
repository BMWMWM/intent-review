package com.example.shipping;

import org.junit.Test;

import static org.junit.Assert.assertEquals;

public class DeliveryTest {
    @Test
    public void 小额订单收取六元配送费() {
        assertEquals(6, Delivery.fee(30));
    }

    @Test
    public void 大额订单免配送费() {
        assertEquals(0, Delivery.fee(80));
    }
}
