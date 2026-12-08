# デバッガー風の値

クーポン適用は下のコードで計算します。

```ts
export function applyCoupon(cart: Cart, code: string): Cart {
  const coupon = coupons.find(c => c.code === code);
  if (!coupon || coupon.expiresAt < now()) return cart;
  return { ...cart, total: cart.total - coupon.amount };
}
```
```values
source: run
1: cart = {id: 1042, total: 5400, items: 3}   code = "SPRING10"
2: coupon = {code: "SPRING10", amount: 540, expiresAt: 2027-03-31}
4: → {id: 1042, total: 4860, items: 3}
```

注文数の上限チェックは [checkout.ts の 110〜115 行](https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/src/cart/checkout.ts#L110-L115) です。

```values
@ https://github.com/acme/shop/blob/0123456789abcdef0123456789abcdef01234567/src/cart/checkout.ts
source: test
112: cart.items.length = 3
113: limit = 50
```
