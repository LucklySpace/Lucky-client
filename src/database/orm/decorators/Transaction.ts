// 事务装饰器工厂
function Transaction() {
  // 日志
  const log = useLogger();
  return function(_target: any, propertyKey: string, descriptor: PropertyDescriptor) {
    const originalMethod = descriptor.value;

    descriptor.value = async function(...args: any[]) {
      const db = (this as any).db;
      // 模拟事务开始
      log.prettyDebug("db", `事务开始：${String(propertyKey)}`);
      await db.beginTransaction();
      try {
        // 执行原始方法
        const result = await originalMethod.apply(this, args);
        // 模拟事务提交
        log.prettyDebug("db", `事务提交：${String(propertyKey)}`);
        // 提交事务
        await db.commit();
        return result;
      } catch (error) {
        // 回滚事务
        await db.rollback();
        log.prettyError("db", `事务回滚：${String(propertyKey)}`, error);
        throw error;
      }
    };

    return descriptor;
  };
}

export { Transaction };

//   // 使用装饰器的类
//   class UserService {
//     @Transaction
//     addUser(user: any) {
//       // 模拟添加用户逻辑
//       console.log(`Adding user: ${user.name}`);
//     }
//   }

//   // 使用装饰器
//   const userService = new UserService();
//   userService.addUser({ name: 'John Doe' });
