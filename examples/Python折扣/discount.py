def payable(total):
    """按订单总额计算应付金额，单位为元。"""
    return total - 20 if total > 100 else total
